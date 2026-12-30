// A picked path only has meaning in this window. Never put this form in project or sync data.
export function studioDefaults() {
  return {
    source:'',workspace:'',python:'',repo:'',vocoder:'',vocoderRepo:'',bank:'',companion:'',companionConfirmed:false,
    trainingVocoder:'',vocoderPe:'parselmouth',
    dictionary:'',peCheckpoint:'',sofaModel:'',pretrained:'',config:'',
    material:'singing',language:'zh',origin:'',authorized:false,pe:'parselmouth',
    mode:'scratch',target:'acoustic',steps:100000,interval:1000,takeCacheGiB:4,device:'cuda',
    autoAlign:true,autoDuration:true,autoExport:true,resume:false
  };
}
export function studioRequest(form, action) {
  const test = action === 'diagnostic';
  const req = {action:test?'train':action,device:test?'cpu':form.device};
  const copy = (...keys) => { for (const key of keys) if (form[key]) req[key]=String(form[key]).trim(); };
  copy('python','workspace');
  if (action === 'probe') { copy('repo'); return req; }
  copy('language');
  if (action === 'validate') { copy('bank','vocoder'); return req; }
  copy('source','origin','material');
  if (form.takeCacheGiB!=null && form.takeCacheGiB!==4) req.takeCacheGiB=form.takeCacheGiB;
  req.authorized=form.authorized===true;
  req.mode=test?'scratch':form.mode;
  req.target=test?'acoustic':req.mode==='vocoder'?'vocoder':form.target;
  req.autoAlign=req.mode!=='vocoder' && Boolean(form.autoAlign);
  if (req.mode!=='vocoder') {
    copy('dictionary');
    if (req.autoAlign) copy('sofaModel');
  }
  // Review the same labels training will consume. Vocoder input needs no
  // phones, while duration and variance require word or note boundaries.
  req.autoDuration=req.target==='acoustic' && (test || ((!!form.autoExport || action==='export') && !!form.autoDuration));
  if (action === 'inspect') return req;
  if (!test && req.target==='acoustic' && (form.autoExport || action==='export')) {
    copy('companion');
    if (req.companion) req.companionConfirmed=form.companionConfirmed===true;
  }
  copy('repo');
  if (req.mode==='vocoder') {
    req.pe=form.vocoderPe || 'parselmouth';
    if (form.trainingVocoder) req.vocoder=String(form.trainingVocoder).trim();
    copy('vocoderRepo');
  } else {
    copy('pe');
    if (req.target==='acoustic') copy('vocoder');
    if (req.pe==='rmvpe') copy('peCheckpoint');
  }
  if (!test) copy('config');
  if (req.mode!=='scratch') copy('pretrained');
  req.steps=test?2:Number(form.steps);
  req.interval=test?1:Number(form.interval);
  req.smoke=test;
  req.resume=!test && !!form.resume;
  req.autoExport=test || !!form.autoExport;
  return req;
}

// Inform users before a long job begins. The main process repeats the checks, including path grants.
export function studioBlocker(r) {
  if (!r.python) return '选择训练环境中的 Python';
  if (r.action==='probe') return '';
  if (!r.workspace) return '请选择独立工作目录';
  if (!/^[a-z][a-z0-9_-]{0,31}$/i.test(r.language || '')) return '请填写语言代码';
  if (r.action==='validate') return r.bank ? '' : '请选择待验证声库';
  if (!r.source) return '请选择录音目录';
  if (!r.authorized || !r.origin) return '填写来源并确认训练授权';
  if (r.takeCacheGiB!=null && (!Number.isInteger(r.takeCacheGiB)||r.takeCacheGiB<0||r.takeCacheGiB>64)) return '录音缓存上限须为 0 到 64 的整数';
  if (r.action==='inspect') return '';
  if (r.companion && !r.companionConfirmed) return '请确认配套模型的使用授权';
  if (r.material!=='singing') return '仅歌唱干声可直接训练';
  if (!r.repo) return '请选择 DiffSinger 仓库';
  if (r.mode==='vocoder' && !r.vocoderRepo) return '请选择 SingingVocoders 仓库';
  if (r.mode==='vocoder' && !['parselmouth','harvest'].includes(r.pe)) return '声码器仅支持 Parselmouth 或 Harvest';
  if (r.mode!=='scratch' && (!r.config || !r.pretrained)) return '请选择底模与训练配置';
  if (r.mode!=='vocoder' && r.target==='acoustic' && !r.vocoder) return '请选择匹配的声码器';
  if (r.pe==='rmvpe' && !r.peCheckpoint) return '请选择 RMVPE 权重';
  if (![r.steps,r.interval].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=1e7)) return '步数与保存间隔须为正整数';
  return '';
}
export function mayInstallStudio(result,action) {
  return ['train','validate','export'].includes(action) && result?.ok===true && !!result.output
    && result.summary?.verified===true && result.summary?.installable===true
    && !result.summary?.warnings?.includes('diagnostics_only');
}
export const studioStages={
  setup:'准备训练环境','setup-check':'检查安装目录','setup-download':'下载依赖','setup-install':'安装依赖','setup-verify':'验证训练环境',
  probe:'检查环境', inspect:'录音质检', estimate:'预估训练空间', prepare:'预处理', train:'训练', diagnostic:'诊断小样',
  export:'导出声库', validate:'验证推理', install:'安装声库', binarize:'预处理', acoustic:'声学模型',
  duration:'时长模型', variance:'方差模型', vocoder:'声码器', align:'音素对齐',
};
export const studioIssues={
  SETUP_OCCUPIED:'安装目录已占用，请另选目录', SETUP_BASE_MISSING:'请指定 Python 3.12 和仓库，或使用内置环境',SETUP_PLATFORM:'请手动指定训练环境',
  SETUP_CHANGED:'环境已变化，请重新检查',SETUP_PLAN_REQUIRED:'请重新检查安装计划',
  SETUP_CONFIRM:'请确认安装清单',SETUP_HASH:'下载文件校验失败',SETUP_TIMEOUT:'下载超时，请重试',
  SETUP_HASH_MISMATCH:'下载文件校验失败',SETUP_SIZE_MISMATCH:'下载文件校验失败',
  SETUP_OVERSIZE:'下载文件校验失败',SETUP_SOURCE_MISMATCH:'下载文件校验失败',
  SETUP_DOWNLOAD_FAILED:'依赖下载失败，请检查网络后重试',SETUP_INSTALL_FAILED:'依赖安装失败，请查看错误详情',
  SETUP_PROBE_FAILED:'训练环境验证失败，请查看错误详情',ENOSPC:'目标盘空间不足',EDQUOT:'目标盘空间不足',
  EACCES:'无法写入所选目录，请检查权限',EPERM:'无法写入所选目录，请检查权限',
  UNAUTHORIZED:'填写来源并确认训练授权', NO_SOURCE:'请选择录音目录', OVERLAP:'工作目录需与素材和环境分开',
  NO_SPACE:'目标盘空间不足', INCOMPLETE_ENVIRONMENT:'训练环境缺少依赖', STUDIO_BUSY:'已有声库任务运行中',
  DATA_REVIEW:'有效录音组不足，请复核标注', VOCODER_MISMATCH:'声码器与声学参数不一致',
  VOCODER_NOT_INSTALLED:'请先安装匹配的声码器', PICK_REQUIRED:'请重新选择本机路径',
  PATH_CHANGED:'目录或文件已变化，请重新选择', BANK_EXISTS:'同名声库已存在，请改名',
  BAD_BANK_NAME:'请输入有效声库名', WORD_ALIGNMENT:'时长训练缺少字音对应关系',
  review_automatic_annotations:'请抽查自动标注', requires_solo_singing:'仅支持干净的单人歌唱',
  mono_16bit_required:'单声道，至少 16 位', recording_format:'录音格式不符', segment_duration:'片段时长异常',
  non_finite:'录音存在无效采样', clipping:'检测到削波', level:'录音电平异常',low_periodicity:'音高不稳定或背景干扰',
  unsafe_file:'不安全的文件路径',no_permission:'缺少训练授权',language_mismatch:'语言与所选不符',
  COMPANION_TARGET:'配套模型仅用于正式声学导出', COMPANION_MANIFEST:'请选择同语言的正式时长或方差导出目录',
  COMPANION_GRAPH:'配套模型需要可独立加载的 ONNX 文件，请重新导出并内嵌权重',
  COMPANION_ASSET:'配套模型文件缺失或路径异常', COMPANION_PROFILE:'配套模型采样率或帧移不一致',
  COMPANION_DURATION:'缺少时长模型，请勾选配套训练时长模型', COMPANION_UNUSED:'已有配套时长训练，请取消勾选或更换模型',
  COMPANION_VARIANCE:'方差模型与声学模型的表现参数不匹配', COMPANION_RIGHTS:'请确认配套模型的使用授权',
  BAD_GROUPS:'请检查录音分组和数据用途', held_out_recording:'仅留作盲听，不参与训练或验证', copy_of_test_recording:'与盲听素材重复，已剔除',
  duplicate_recording:'重复录音',alignment_boundary:'请检查标注边界',unreadable_recording_or_label:'无法读取录音或标注',
  inconsistent_level:'录音间音量差异过大',unaligned_lab:'标注缺少时间',missing_alignment:'缺少音素对齐',
  alignment_length:'时长与录音不符',word_alignment:'字音对应不完整',note_alignment:'音符与录音不符',
  sofa_required:'请选择 SOFA 对齐模型',parselmouth_required:'需安装 Parselmouth',
  uncertain_phoneme_alignment:'请复核音素对齐', uncertain_notes:'请复核音符',
  DIAGNOSTIC_ONLY:'仅用于诊断，不可安装',
  duration_from_scratch:'时长模型将从零训练', short_dataset:'样本较短，需补充录音', diagnostics_only:'仅用于诊断，不可安装',
  independent_recordings_required:'有效录音组不足，请复核标注',
  unseen_validation_phonemes:'验证集含未训练的音素', phonetic_input_only:'仅支持音素输入',
  test_silence_padding:'诊断副本已补静音', test_ap_alias:'诊断副本已合并换气标记',
  standalone_acoustic_needs_duration_and_vocoder:'需配套时长模型与声码器',
};
