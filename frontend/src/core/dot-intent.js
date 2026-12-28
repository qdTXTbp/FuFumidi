// Only parse the user's offline text. No model response, pasted file or external
// command is ever interpreted as an edit. All edits produce a review first.
const digits = {零:0,一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
const traditional = {兩:'两',個:'个',軌:'轨',選:'选',區:'区',擇:'择',當:'当',調:'调',轉:'转',時:'时',長:'长',強:'强',
  設:'设',為:'为',減:'减',縮:'缩',檢:'检',節:'节',刪:'删',傳:'传',銷:'销',別:'别',動:'动',議:'议',覽:'览'};
function numeral(s) {
  if (s in digits) return String(digits[s]);
  if (s.includes('十')) {
    const [a,b] = s.split('十');
    return String((digits[a] || 1) * 10 + (digits[b] || 0));
  }
  return s;
}

export function dotIntent(input) {
  let text = String(input ?? '').slice(0,1600).normalize('NFKC').trim().toLowerCase()
    .replace(/[兩個軌選區擇當調轉時長強設為減縮檢節刪傳銷別動議覽]/g,c=>traditional[c])
    .replace(/[−–]/g,'-').replace(/两/g,'二').replace(/八度/g,' octave ')
    .replace(/[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九](?=\s*(?:个|[轨軌拍度]|半音|八度|分音符|小节))/g,numeral)
    .replace(/([一二])(?=\s*octave)/g,numeral)
    .replace(/\b(one|two|three|four)\b/g, s => String(['','one','two','three','four'].indexOf(s)));
  if (!text || /https?:|:\/\/|\b(?:send|upload|download|fetch|delete|erase|remove)\b|上传|发送|删除|清空|消去|削除|送信/.test(text)) return null;

  const track = text.match(/第\s*(\d+)\s*[轨軌]|\btrack\s*#?\s*(\d+)\b|(?:トラック|轨道|音轨)\s*(\d+)/);
  if (track) text = text.replace(track[0],'');
  const selected = /选区|选中|已选|选择的|所选|选択|选んだ|\bselect(?:ed|ion)\b/.test(text);
  const whole = /整曲|整首|全曲|全工程|整个工程|所有轨|全部轨|全轨|全トラック|曲全体|\b(?:all tracks?|whole (?:song|project)|entire (?:song|project))\b/.test(text);
  const single = track || /本轨|当前轨|这一轨|此轨|このトラック|現在のトラック|\b(?:this|current|active) track\b/.test(text);
  if (Number(selected) + Number(whole) + Number(!!single) > 1) return {kind:'clarify'};
  const scope = track ? 'track:' + (Number(track[1] || track[2] || track[3])-1) :
    selected ? 'selection' : whole ? 'song' : single ? 'track' : undefined;
  const intent = (kind, rule) => ({kind, ...(scope ? {scope} : {}), ...(rule ? {rule} : {})});
  if (/撤[回销]|復元|元に戻|取り消|undo\b/.test(text)) return intent('undo');
  const transpose = /移调|转调|[升降]调|半音|八度|オクターブ|\b(?:transpose|semitones?|octaves?)\b/.test(text);
  const velocity = /力度|力道|ベロシティ|\b(?:velocity|velocities|softer|louder)\b/.test(text);
  const length = /时值|音长|音符长度|拉长|缩短|延长|音価|音の长さ|\b(?:durations?|note lengths?|shorten|lengthen)\b/.test(text);
  const quantize = /量化|吸附到|对齐到|クオンタイズ|\b(?:quantiz\w*|quantis\w*|snap to)\b/.test(text);
  const edits = [transpose,velocity,length,quantize].filter(Boolean).length;
  const report = /概况|概览|摘要|分析|建议|检查|体检|音域|音高范围|多少|几个|拍号|速度是|当前速度|音轨数|音符数|概況|概要|音域|診断|提案|いくつ|\b(?:summary|summarize|inspect|analy[sz]e|diagnos\w*|suggest\w*|review|pitch range|how many|bpm|tempo|time signature|check|stats)\b/.test(text);
  if (report || /^(?:bpm|tempo|选区|全曲|曲目|工程|selection|project overview|song overview)[?？]?$/.test(text)) return intent('report');
  if (!edits) return null;
  // Do not treat a named instrument, pitch or unsupported range as the entire scope.
  if (edits !== 1 || /(?:鼓轨|鼓点|贝斯|吉他|钢琴|人声|小提琴|小节)|\b(?:bass|piano|drums?|guitar|vocals?|violin|percussion|[a-g][#b]?-?\d+)\b/.test(text) ||
      /别|不[要许做改用]|避免|禁止|しない|せず|\b(?:not|never|don[’']?t|except|without)\b|第\s*\d+\s*小节|\b(?:bars?|measures?)\s*\d/.test(text))
    return intent('clarify');

  const down = /降低|降[低调]?|减|下[调移]|缩短|下げ|下に|弱く|\b(?:down|lower|decrease|reduce|softer|shorten)\b/.test(text);
  const up = /提高|升|加|上[调移]|拉长|延长|上げ|上に|强く|\b(?:up|raise|increase|louder|lengthen)\b/.test(text);
  if (down && up) return intent('clarify');
  if (quantize) {
    const fraction = text.match(/1\s*\/\s*(\d+)|(\d+)\s*(?:分音符|th(?:\s+notes?)?\b|分の音符)/);
    const percent = text.match(/(\d+)\s*%/);
    const strength = percent ? Number(percent[1]) : 100;
    const grid = fraction ? Number(fraction[1] || fraction[2]) : 16;
    const remaining = text.replace(fraction?.[0] || '', '').replace(percent?.[0] || '', '');
    if (/\d|\/|%|[-+]/.test(remaining) || ![4,8,16,32,64].includes(grid) || strength < 1 || strength > 100)
      return intent('clarify');
    return intent('edit',{action:'quantize', grid, strength});
  }

  const nums = text.match(/[+-]?\s*\d+(?:[.]\d+)?/g) || [];
  if (nums.length > 1 || /[.]\d|\//.test(text)) return intent('clarify');
  const literal = nums[0]?.replace(/\s/g,'') || '';
  const n = Number(literal);
  if (up && n < 0 || down && literal.startsWith('+')) return intent('clarify');
  const direction = down || n < 0 ? -1 : 1;
  if (length) {
    if (!literal || !text.includes('%')) return intent('clarify');
    const relative = !/到|至|为|设成|にする|\bto\b/.test(text) && (up || down || /^[+-]/.test(literal) || /\bby\b/.test(text));
    const amount = relative ? 100 + direction*Math.abs(n) : n;
    if (amount < 10 || amount > 400) return intent('clarify');
    return intent('edit',{action:'duration', amount});
  }
  if (text.includes('%')) return intent('clarify');
  if (transpose) {
    const octave = /[八8]度|オクターブ|\boctaves?\b/.test(text);
    const steps = literal ? Math.abs(n) : (up || down ? 1 : 0);
    const amount = direction * steps * (octave ? 12 : 1);
    return amount && Math.abs(amount) <= 24 ? intent('edit',{action:'transpose', amount}) : intent('clarify');
  }
  const absolute = /设为|设成|设定|调成|至|到|统一|固定|に設定|揃え|\b(?:set|fix|to)\b|=/.test(text) || (!up && !down && !/^[+-]/.test(literal));
  if (absolute) return n >= 1 && n <= 127 ? intent('edit',{action:'velocity-set', amount:n}) : intent('clarify');
  const amount = direction * (literal ? Math.abs(n) : 8);
  return amount && Math.abs(amount) <= 126 ? intent('edit',{action:'velocity',amount}) : intent('clarify');
}
