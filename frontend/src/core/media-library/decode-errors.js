// Only use the disk-space aliases while opening media. An export destination
// or a library copy can independently run out of space.
export function decodeErrorCode(error) {
  const code=error?.error||error?.message||error;
  if(code==='AUDIO_LONG')return code;
  if(code==='AUDIO_CACHE'||code==='AUDIO_SPACE'||code==='ENOSPC')return 'AUDIO_CACHE';
  return '';
}

export function decodeErrorMessage(error,t) {
  switch(decodeErrorCode(error)){
    case 'AUDIO_LONG':return t('这段音频过长，无法可靠定位。请先转换为 FLAC 或分段后重试。');
    case 'AUDIO_CACHE':return t('解码缓存空间不足。请清理缓存或释放磁盘空间后重试。');
    default:return '';
  }
}
