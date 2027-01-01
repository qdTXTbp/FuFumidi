// Keep every launch surface aligned. Only explicit confirmation of the
// requested model authorizes this download. A retry reuses no prior grant.
export async function confirmModelDownload(app, model, t) {
  if (!model?.termsRequired && !model?.id?.startsWith('gsv_voice_')) return true;
  const lines = [model.use, model.note, model.homepage, t('确认已阅读作者条款、具备所需授权并信任此来源的权重。')];
  return (await app.confirmDialog({
    title:model.name, msg:lines.filter(Boolean).join('\n'), okText:t('同意并下载'),
  })) === true;
}
