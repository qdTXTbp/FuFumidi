'use strict';

// File sizes and LFS OIDs are pinned to the model publisher's revision.
// Non-LFS configs use SHA-256 of the raw file, not the git blob identifier.
const repo = 'https://huggingface.co/lj1995/GPT-SoVITS';
const version = '8f8857563c040d542de108a2c18b0425abd6c9c5';
const source = [
  ["chinese-hubert-base/config.json",1449,"c3e5060a1277e0f078cc6be9da4528a605dba6ece93018981fe2c820e5c7b103"],
  ["chinese-hubert-base/preprocessor_config.json",212,"dcd684124d06722947939d41ea6ae58dbf10968c60a11a29f23ddc602c64a29b"],
  ["chinese-hubert-base/pytorch_model.bin",188811417,"24164f129c66499d1346e2aa55f183250c223161ec2770c0da3d3b08cf432d3c"],
  ["chinese-roberta-wwm-ext-large/config.json",963,"3d57de2fd7e80d0e5c8ff194f0bbb6baa10df7e43fc262a0cc71298a78b0a3e5"],
  ["chinese-roberta-wwm-ext-large/pytorch_model.bin",651225145,"e53a693acc59ace251d143d068096ae0d7b79e4b1b503fa84c9dcf576448c1d8"],
  ["chinese-roberta-wwm-ext-large/tokenizer.json",268962,"173796956820ea27bd14f76bf28162607ff4254807e2948253eb5b46f5bb643b"],
  ["gsv-v2final-pretrained/s1bert25hz-5kh-longer-epoch=12-step=369668.ckpt",155315150,"732f94e63b148066e24c7f9d2637f3374083e637635f07fbdb695dee20ddbe1f"],
  ["gsv-v2final-pretrained/s2G2333k.pth",106035259,"924fdccaa3c574bf139c25c9759aa1ed3b3f99e19a7c529ee996c2bc17663695"],
  ["gsv-v4-pretrained/s2Gv4.pth",769025545,"906fe22f48c3e037a389df291d4d32a9414e15dbb8f9628643e83aaced109ea4"],
  ["gsv-v4-pretrained/vocoder.pth",57781109,"4d611913df7b12d49e8976c944558d2d096816365edfc6c35a9e85b67dd14ed9"],
  ["gsv-v5-pretrained/s2Gv5dev.pth",766385517,"16c11fc588a9229a479316a11fc0f518087e79773f5271666a90b39d50460407"],
  ["gsv-v5-pretrained/s2Gv5turbo.pth",766406144,"287b32a06b7d486f5303ec520468b0728fb01aac8b0f5d86fd5455c9a1d3e022"],
  ["gsv-v5-pretrained/vocoder.pth",57761163,"b7543c83222aa2105bb4efb56845086bc5f2eeba61243d723ffa062052b3221f"],
  ["s1v3.ckpt",155284856,"87133414860ea14ff6620c483a3db5ed07b44be42e2c3fcdad65523a729a745a"],
  ["sv/pretrained_eres2netv2w24s4ep4.ckpt",107528697,"4f5a0bf73c61eb41b174e1bb54e7ee3c83233892be8e0af1f187024e8e581a35"],
  ["v2Pro/s2Gv2Pro.pth",162303657,"0f8ead815234365edf045c6d86370ed6e4f440e8195be77ff0ea72684ad406a5"],
  ["v2Pro/s2Gv2ProPlus.pth",200125741,"d42a22bbbf65fb2bbdd45ad6a66841156977db45c7aabe0a6992ff378d9c7d3b"],
];

function entry(id, name, arch, use, pick) {
  const components = source.filter(([file]) => pick.test(file)).map(([file, size, sha256]) => ({
    path: file, size, sha256, url: repo + '/resolve/' + version + '/' + file,
  }));
  const size = components.reduce((n, item) => n + item.size, 0);
  return [id, { id, name, kind: 'gpt', arch, use, type: 'pack', dest: 'gpt-sovits-packs/' + id,
    components, size, minSize: size, downloadable: true, repo, note: 'lj1995 · MIT · GPT-SoVITS' }];
}

// Electron never imports a checkpoint. A user-approved local Fabric worker
// loads the selected profile or the files can be exported for external use.
const registry = Object.fromEntries([
  entry('gsv_text', 'RoBERTa + Chinese HuBERT', 'GPT-SoVITS', '共享文本与语音编码器', /^chinese-/),
  entry('gsv_base', 'S1 · GPT', 'GPT-SoVITS', 'V2 Pro、V4、V5 共用', /^s1v3\./),
  entry('gsv_v2', 'GPT-SoVITS V2', 'V2', 'GPT 与 SoVITS 权重', /^gsv-v2/),
  entry('gsv_sv', 'ERes2NetV2', 'V2 Pro', 'V2 Pro 系列说话人验证', /^sv\//),
  entry('gsv_pro', 'SoVITS V2 Pro', 'V2 Pro', '语音合成 · V2 Pro', /\/s2Gv2Pro\.pth$/),
  entry('gsv_plus', 'SoVITS V2 Pro Plus', 'V2 Pro', '语音合成 · V2 Pro Plus', /\/s2Gv2ProPlus\.pth$/),
  entry('gsv_v4', 'SoVITS V4', 'V4', '语音模型与 V4 声码器', /^gsv-v4/),
  entry('gsv_vocoder5', 'V5 Vocoder', 'GPT-SoVITS', 'V5 共用声码器', /^gsv-v5-pretrained\/vocoder\.pth$/),
  entry('gsv_turbo', 'SoVITS V5 Turbo', 'V5 Turbo', '语音合成 · V5 Turbo', /\/s2Gv5turbo\.pth$/),
  entry('gsv_dev', 'SoVITS V5 Dev', 'V5 Dev', '语音合成 · V5 Dev', /\/s2Gv5dev\.pth$/),
]);
const profiles = {
  v2: ['gsv_text','gsv_v2'],
  v2Pro: ['gsv_text','gsv_base','gsv_sv','gsv_pro'],
  v2ProPlus: ['gsv_text','gsv_base','gsv_sv','gsv_plus'],
  v4: ['gsv_text','gsv_base','gsv_v4'],
  v5turbo: ['gsv_text','gsv_base','gsv_turbo','gsv_vocoder5'],
  v5dev: ['gsv_text','gsv_base','gsv_dev','gsv_vocoder5'],
};

module.exports = { registry, profiles, repo, version };
