import { bandOf, completionUnits } from './evaluation.js';
import { FIRST_CONCERT, DEFAULT_THEME_SOURCE, concert } from './concert.js';

export const THEME_PRICE=600;
export const BAND_BONUSES=Object.freeze([20,40,60,0]);
const caps=BAND_BONUSES.map((_,i)=>BAND_BONUSES.slice(0,i+1).reduce((a,b)=>a+b,0));
export const REWARD_KEY='recitalWallet';
const validKey=k=>typeof k==='string'&&/^[a-f0-9]{64}\.\d{1,6}$/.test(k);
const premium=i=>Number.isInteger(i)&&i!==DEFAULT_THEME_SOURCE&&!!concert(i);
export function ownsTheme(wallet,i){
  return Number.isInteger(i)&&i>=0&&(i<FIRST_CONCERT||i===DEFAULT_THEME_SOURCE||
    premium(i)&&(wallet?.owned?.includes(i)||wallet?.retained?.includes(i)));
}

// Receipts, not a mutable balance, are authoritative. The key includes the
// sequence of a format-2 MIDI, independent of pathname, lane count or chart.
export function readWallet(raw={}){
  const earned=Object.fromEntries(Object.entries(raw?.earned||{}).filter(([k,v])=>validKey(k)&&caps.includes(v)));
  const total=Object.values(earned).reduce((a,b)=>a+b,0);
  const sources=list=>Array.isArray(list)?[...new Set(list.filter(premium))]:[];
  const retained=sources(raw?.retained);
  const owned=sources(raw?.owned).filter(id=>!retained.includes(id)).slice(0,Math.floor(total/THEME_PRICE));
  return {earned,owned,retained,total,balance:total-THEME_PRICE*owned.length};
}
export function rewardFor(wallet,key){
  return validKey(key)&&caps.includes(wallet?.earned?.[key])?wallet.earned[key]:0;
}
export function creditSong(raw,replay){
  const wallet=readWallet(raw);
  const {summary:s,musicKey:key,origin,options:o}=replay;
  if(!validKey(key)||!s?.total||s.failed||!['free','ranked','duet'].includes(s.category)||
    !o||o.auto||o.guide||o.from||o.to||o.loop||o.hand||o.challenge||o.sound==='assist'||o.sound==='wait'||
    s.changes?.some(v=>v.kind==='sound'&&['wait','assist'].includes(v.value))||
    origin==='custom'||s.expected!==s.total||completionUnits(s)<500)return {wallet,bonus:0};
  const claimed=rewardFor(wallet,key);
  const cap=caps[bandOf(o.level)];
  const bonus=Math.max(0,cap-claimed);
  if(bonus){
    wallet.earned[key]=cap;
    wallet.total+=bonus;wallet.balance+=bonus;
  }
  return {wallet,bonus};
}
export function buyTheme(raw,id){
  const wallet=readWallet(raw);
  if(!premium(id)||ownsTheme(wallet,id)||wallet.balance<THEME_PRICE)return wallet;
  wallet.owned.push(id);wallet.balance-=THEME_PRICE;
  return wallet;
}
