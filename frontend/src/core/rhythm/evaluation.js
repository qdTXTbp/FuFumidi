import { levelOf } from './difficulty.js';

// The difficulty of a chart and the grade of a performance are independent.
export const BANDS=Object.freeze([
  {title:'普通',min:1,max:3,defaultLevel:2},
  {title:'困难',min:4,max:7,defaultLevel:6},
  {title:'大师',min:8,max:11,defaultLevel:9},
  {title:'传说',min:12,max:15,defaultLevel:13},
].map(Object.freeze));
export function bandOf(level){
  const n=levelOf(level);
  return BANDS.findIndex(b=>n<=b.max);
}
export const RATINGS=Object.freeze([
  {title:'余音绕梁',min:50},
  {title:'声动梁尘',min:70},
  {title:'高遏行云',min:90},
  {title:'大师天籁',min:100},
].map(Object.freeze));

const count=x=>Number.isSafeInteger(x)&&x>=0?x:0;
export function goodHits(s){
  return s.good==null&&s.ok==null?
    Math.max(0,count(s.total)-count(s.miss)-count(s.perfect)):count(s.good)+count(s.ok);
}

// A long note is settled exactly once, after its release. Preserve timing
// sub-grades for the precision score, input analysis and deterministic replay.
// Integer tenths keep a near-perfect run visibly below 100% (also at 49.99%).
export function completionUnits(s,expected=s?.expected??s?.total){
  if(!s)return 0;
  if(count(expected)&&Number.isSafeInteger(s.perfect)){
    const total=Math.max(expected,count(s.total));
    const perfect=Math.min(count(s.perfect),Math.max(0,total-count(s.miss)));
    const good=Math.min(goodHits(s),Math.max(0,total-perfect-count(s.miss)));
    return Math.floor((1000*perfect+700*good)/total);
  }
  if(Number.isFinite(s.completion))return Math.max(0,Math.min(1000,Math.floor(s.completion*10)));
  // Old local score headers stored a rounded accuracy and a finer 1M score.
  // Do not invent note counts or confer a perfect medal on a rounded 99.999%.
  if(Number.isFinite(s.score))return Math.max(0,Math.min(1000,Math.floor(s.score/1000)));
  if(Number.isFinite(s.accuracy))return Math.max(0,Math.min(1000,Math.floor(s.accuracy*10)));
  return 0;
}
export const completionText=(s,expected)=>(completionUnits(s,expected)/10).toFixed(1)+'%';
export function ratingIndex(s){
  if(!s||s.failed||s.category==='preview'||s.total===0)return -1;
  const n=completionUnits(s);
  return RATINGS.findLastIndex(row=>n>=row.min*10);
}
export const ratingOf=s=>RATINGS[ratingIndex(s)]?.title||'暂无评级';
// Performance decoration, deliberately absent from stored scores. A
// rounded percentage or a partial preview cannot earn a full-chart badge.
export function streakBadge(s){
  if(!s||s.failed||!s.cleared||s.miss!==0||s.tails?.miss||
    !Number.isSafeInteger(s.expected)||s.expected<=0||s.total!==s.expected||
    s.best!==s.total||['preview','practice','assisted'].includes(s.category))return '';
  if(s.pitchTotal>0&&s.pitchCorrect!==s.pitchTotal)return '';
  return s.perfect===s.total&&(!s.tails||s.tails.perfect===s.tails.total)?'AP':'FC';
}
export function recordEvaluation(s){
  return {expected:s.expected??s.total,total:s.total,perfect:s.perfect,good:goodHits(s),miss:s.miss,
    completion:completionUnits(s)/10,failed:!!s.failed,rating:ratingOf(s),tails:s.tails};
}
