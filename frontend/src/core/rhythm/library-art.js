import { RHYTHM_LIBRARY as ink, RHYTHM_SLEEVE_COLORS as plates } from '../palette.js';
import { libraryIndex } from './library.js';

const prints = {
  'selection-11':'polar','selection-13':'garden','selection-14':'orbit','selection-15':'feather',
  'selection-16':'chapel','selection-17':'serpent','selection-18':'harp','selection-19':'carnival'
};
const colors=Object.keys(plates);
export function sleeveScene(item){
  if (Object.hasOwn(prints,item.id)) return prints[item.id];
  // Step through every color before repeating it. Offset the sequence
  // between blocks so neighbours in a long playlist stay easy to distinguish.
  if(item.batch&&Number.isInteger(item.i)&&item.i>=19){
    const index=item.i-19;
    return colors[(index*7+Math.floor(index/colors.length)*3)%colors.length];
  }
  return Object.hasOwn(plates,item.scene) ? item.scene : colors[libraryIndex(item)%colors.length];
}
export const sleeveColors = scene => {
  const color = Object.hasOwn(plates,scene) ? plates[scene] : plates.sky;
  return [color,color];
};
export const libraryInk = Object.fromEntries(Object.entries(ink).map(([k,v]) => ['--lib-'+k,v]));

// A single flat ground, with the paper's own light and dark tones as overprint.
// The wide version reserves the right-hand side for the actual song title.
export function paintSleeve(c, width, height, scene = 'sky', identity = '') {
  if (!c || width <= 0 || height <= 0) return;
  const seed = libraryIndex({key:String(identity || scene)});
  const wide = width > height * 1.35, small = height < 190;
  const unit = Math.min(height,width) / 500;
  const radius = small ? 7 : 2.3;
  const tau = 2 * Math.PI;
  const variant = (seed + Math.max(0,colors.indexOf(scene))) % 5;
  const phase = (seed % 31) / 31;
  c.save();
  c.fillStyle = sleeveColors(scene)[0];
  c.fillRect(0,0,width,height);
  c.translate(wide ? Math.min(width * .17,height * .365) : width * .44,height * (wide ? .43 : .42));
  c.scale(unit,unit);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = c.fillStyle = ink.cream;
  const stroke = (alpha, weight = radius) => {
    c.globalAlpha = alpha;
    c.lineWidth = weight;
    c.stroke();
  };
  const ring = (r,alpha,weight = radius) => {
    c.beginPath();
    c.arc(0,0,r,0,tau);
    stroke(alpha, weight);
  };
  if (variant === 0) {
    // Vinyl. The spaces between groups keep small discs legible.
    for (let r = 112; r <= 305; r += small ? 29 : 10) {
      if (r === 182 || r === 252) continue;
      ring(r,.09 + .085 * Math.cos(r / 23));
    }
    ring(80,.18,small ? 10 : 3);
    ring(48,.065,48);
    ring(9,.36,small ? 16 : 6);
  } else if (variant === 1) {
    // A set of concentric, rounded tape loops.
    c.rotate((.10 + .08 * phase) * Math.PI);
    for(let i=0;i<15;i+=small?3:1) {
      const r=19+i*17;
      c.beginPath();
      c.arc(0,-102,r,Math.PI,0);
      c.arc(0,102,r,0,Math.PI);
      c.closePath();
      stroke(.055+.16*(1-i/15));
    }
  } else if (variant === 2) {
    // Offset paths ripple through one another like an oscilloscope trace.
    for (let i=-10;i<=10;i+=small?4:1) {
      c.beginPath();
      for (let x=-315;x<=315;x+=6) {
        const t = x / 315;
        const fade = Math.sqrt(1-t*t);
        const y = (10 * i + Math.cos(t * 4.8 + .14 * i + phase * 3) * 122 * fade) * fade;
        if (x===-315) c.moveTo(x,y);
        else c.lineTo(x,y);
      }
      stroke(.07 + .11 * (1 - Math.abs(i) / 11));
    }
  } else if (variant === 3) {
    // A halftone field with a soft edge, printed in a single ink.
    const step = small ? 43 : 21;
    c.rotate(-.19);
    c.beginPath();
    for (let x=-294;x<=294;x+=step) for (let y=-294;y<=294;y+=step) {
      const size = 1 - Math.hypot(x,y)/309;
      if (size <= 0) continue;
      const r = (.29+.16*Math.sin(x/64+y/41+phase*tau)) * step * Math.sqrt(size);
      c.moveTo(x+r,y);
      c.arc(x,y,r,0,tau);
    }
    c.globalAlpha=.22;
    c.fill();
  } else {
    // Rounded level meters with alternating groups of light and shade.
    c.rotate(-.24);
    for (let i=-12;i<=12;i+=small?3:1) {
      const h=24+(1-Math.abs(i)/13)*(126+76*Math.cos(i*.78+phase*tau));
      c.beginPath();
      c.moveTo(i*24,-h);
      c.lineTo(i*24,h);
      c.strokeStyle=i%7===0 ? ink.ink : ink.cream;
      stroke(.05+.11*(1-Math.abs(i)/13),small?31:13);
    }
  }
  c.restore();
}
