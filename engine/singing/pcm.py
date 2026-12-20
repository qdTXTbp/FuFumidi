"""Bounded PCM16 output shared by OpenUtau and DiffSinger."""
import wave

import numpy as np


def write_mono16(path, samples, rate):
    """Clip and truncate toward zero, exactly like the original scalar writer."""
    count = len(samples)
    # NumPy changed promotion of float32 scalars between 1.x and 2.x.
    dtype = np.asarray(samples[0] * 32767).dtype if count and isinstance(samples, np.ndarray) else np.float64
    if not np.issubdtype(dtype, np.floating):
        dtype = np.float64
    with wave.open(str(path), 'wb') as writer:
        writer.setparams((1, 2, int(rate), count, 'NONE', 'not compressed'))
        for start in range(0, count, 65536):
            chunk = np.asarray(samples[start:start + 65536], dtype=dtype)
            if chunk.ndim != 1 or not np.isfinite(chunk).all():
                raise ValueError('渲染音频中包含无效采样')
            pcm = (np.clip(chunk, -1., 1.) * 32767).astype('<i2')
            writer.writeframesraw(pcm)
    return count
