"""SCNet variants for the two small MUSDB18 checkpoints.

Reference architectures and checkpoint names from ZFTurbo's MSST releases
v1.0.14 and v1.0.16. Reuse the bundled pymss SCNet encoder/decoder, STFT
conventions, RoFormer blocks and separator, without mutating their globals.
"""

import torch
from torch import nn
from torch.nn import functional as F

from pymss.config import load_config
from pymss.modules.bs_roformer.common import RotaryEmbedding
from pymss.modules.bs_roformer.transformer import Transformer
from pymss.modules.scnet import SCNet
from pymss.separator import MSSeparator


class _DualAxis(nn.Module):
    """Residual attention over frequencies, then over time."""

    def __init__(self, width, params):
        super().__init__()
        self.norm_layers = nn.ModuleList(nn.GroupNorm(1, width) for _ in range(2))

        def attention():
            return Transformer(dim=width, **params)

        self.freq_layer = attention()
        self.time_layer = attention()

    def forward(self, x):
        # Both paths operate on (sequences, positions, embedding width).
        for dim, norm, layer in zip((2, 3), self.norm_layers, (self.freq_layer, self.time_layer)):
            grid = norm(x).movedim((dim, 1), (-2, -1))
            output = layer(grid.flatten(0, 1)).reshape_as(grid)
            x = x + output.movedim((-2, -1), (dim, 1))
        return x


def _transformer_model(settings):
    kwargs = dict(settings)
    params = {key[5:]: kwargs.pop(key) for key in list(kwargs) if key.startswith("tran_")}
    params["rotary_embed"] = RotaryEmbedding(dim=params.pop("rotary_embedding_dim"))
    model = SCNet(**kwargs)
    # This parameter exists in the published state dict but the upstream
    # forward pass starts directly with the encoder, without first_conv.
    model.first_conv = nn.Conv2d(model.dims[0], model.dims[0], 1, bias=False)
    model.separation_net.dp_modules = nn.ModuleList(
        _DualAxis(model.dims[-1] * (1 + i % 2), params) for i in range(kwargs["num_dplayer"])
    )
    return model


class _Masked(SCNet):
    """Estimate bounded complex masks and apply them to the original STFT."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        bins = self.stft_config["n_fft"] // 2 + 1
        self.pos_embed_f = nn.Parameter(torch.zeros(1, self.dims[0], bins, 1))
        self.register_buffer("window", torch.hann_window(self.stft_config["win_length"]), persistent=False)
        size = self.dims[0] * len(self.sources)
        self.mask_layer = nn.Sequential(
            nn.Conv2d(size, 64, 3, padding=1), nn.GELU(), nn.Conv2d(64, size, 1), nn.Tanh()
        )

    def forward(self, audio):
        batch, channels, length = audio.shape
        # Odd hop count -> even STFT frame count, required by the path FFT.
        hops = (length // self.hop_length + 1) | 1
        padded = F.pad(audio.flatten(0, 1), (0, hops * self.hop_length - length))
        options = dict(self.stft_config, window=self.window)
        spectrum = torch.stft(padded, return_complex=True, **options)
        bins, steps = spectrum.shape[-2:]
        features = torch.view_as_real(spectrum).movedim(-1, 1).reshape(batch, channels * 2, bins, steps)
        x = features + self.pos_embed_f
        saved = []
        for encoder in self.encoder:
            x, *aux = encoder(x)
            saved.append(aux)
        x = self.separation_net(x)
        for (fuse, up), (skip, sizes, original) in zip(self.decoder, reversed(saved)):
            x = up(fuse(x, skip), sizes, original)
        mask = self.mask_layer(x).float().reshape(batch, len(self.sources), channels, 2, bins, steps)
        mask = torch.complex(mask[:, :, :, 0], mask[:, :, :, 1])
        restored = mask * spectrum.reshape(batch, 1, channels, bins, steps)
        waves = torch.istft(restored.flatten(0, 2), **options)
        return waves.reshape(batch, len(self.sources), channels, -1)[..., :length]


class SmallSCNetSeparator(MSSeparator):
    def load_model(self):
        config = load_config(self.config_path)
        if self.model_type == "scnet_tran":
            model = _transformer_model(config.model)
        elif self.model_type == "scnet_masked":
            model = _Masked(**config.model)
        else:
            raise ValueError(self.model_type)
        weights = torch.load(self.model_path, map_location="cpu", weights_only=True)
        model.load_state_dict(weights, strict=True)
        self.update_inference_params(config, self.inference_params)
        self.apply_model_inference_config(model, config)
        model = model.eval().to(self.device)
        if self.model_type == "scnet_tran":
            # The Tran checkpoint was trained with a rectangular window.
            model.stft_config["window"] = torch.ones(model.stft_config["win_length"], device=self.device)
        return model, config
