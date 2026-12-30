import { buildFullScore, songToMusicXMLTrack } from '../../musicxml_out.js';
import { scoreMeasureMap } from '../../measure_map.js';
import { parseScoreDom, SCORE_LIMIT } from '../../score-container.js';

export function scoreSource(song, xml, track) {
  if (xml) {
    if (typeof xml === 'string' && xml.length > SCORE_LIMIT) throw new Error('SCORE_LIMIT');
    if (typeof xml !== 'string' ||
        /<!ENTITY\b|<!DOCTYPE[^>]*\[|<(?:[\w.-]+:)?(?:image|script|include|link)\b/i.test(xml)) {
      throw new Error('SCORE_XML');
    }
    // MusicXML often includes a public Recordare DTD. Never resolve it.
    xml = xml.replace(/<!DOCTYPE[^>]*>/i, '');
    let measures = 0;
    const tag = /<(?:[\w.-]+:)?measure(?=[\s/>])/g;
    while (tag.test(xml)) if (++measures > 100000) throw new Error('SCORE_LIMIT');
    let doc;
    try { doc = parseScoreDom(xml); }
    catch { throw new Error('SCORE_XML'); }
    if (!['score-partwise','score-timewise'].includes(doc.documentElement.localName)) {
      throw new Error('SCORE_XML');
    }
    return { xml };
  }
  if (!song?.tracks?.length || typeof song.baseSec !== 'function') throw new Error('SCORE_EMPTY');
  const solo = Number.isInteger(track) && track >= 0;
  const tracks = (solo ? [song.tracks[track]] : song.tracks).filter(tr => tr?.notes?.length);
  if (!tracks.length) throw new Error('SCORE_EMPTY');
  // The editor may have extended a track since totalTicks was last updated.
  // Use the effective note range that the notation converter will materialize.
  let through = 0;
  for (const tr of tracks) for (const n of tr.notes) {
    if (!Number.isFinite(n.start) || !Number.isFinite(n.end) || n.start < 0 || n.end < n.start) {
      throw new Error('SCORE_TIMING');
    }
    through = Math.max(through, n.end);
  }
  const meter = scoreMeasureMap(song, through);
  // Guard against allocation explosions from damaged tick deltas / meters
  // before converting sparse events into an explicit measure for each part.
  if (!Number.isSafeInteger(meter.count) || meter.count * tracks.length > 100000) throw new Error('SCORE_LIMIT');
  // Each crossed measure creates an additional tied note. Bound the minimum
  // XML footprint before allocating a pathological number of split segments.
  let pieces = 0;
  for (const tr of tracks) for (const n of tr.notes) {
    pieces += 1 + Math.max(0, meter.indexAt(n.end - 1) - meter.indexAt(n.start));
    if (pieces * 120 > SCORE_LIMIT) throw new Error('SCORE_LIMIT');
  }
  if (solo) {
    const noteMap = new Map();
    const xml = songToMusicXMLTrack(song, track, noteMap);
    if (xml.length > SCORE_LIMIT) throw new Error('SCORE_LIMIT');
    return { xml, noteMap, meter };
  }
  const score = buildFullScore(song);
  if (score.xml.length > SCORE_LIMIT) throw new Error('SCORE_LIMIT');
  return { xml:score.xml, noteMap:score.noteMap, meter };
}

export function engravingOptions(mode, width, height) {
  const across = mode === 'horizontal';
  // Fixed engraving density per aspect, independent of export DPI.
  const pageWidth = across ? 1720 : Math.round(Math.min(1700, Math.max(920, 950 * width / height)));
  return {
    pageWidth, pageHeight:across ? 1150 : Math.round(Math.min(2900, Math.max(480, pageWidth * height / width * 0.92))),
    pageMarginLeft:24, pageMarginRight:24, pageMarginTop:48, pageMarginBottom:36,
    scale:100, svgViewBox:true, header:'none', footer:'none',
    // Centre short standalone scores on their engraved content. The horizontal
    // conveyor keeps a uniform page stride for seamless long-score panning.
    adjustPageHeight:true, adjustPageWidth:!across, condense:'none', breaks:'auto', systemMaxPerPage:across ? 1 : 0,
    spacingStaff:8, spacingSystem:6, spacingLinear:0.29, spacingNonLinear:0.6,
  };
}

const translation = node => /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(node.getAttribute('transform') || '');
const has = (node, word) => (node.getAttribute('class') || '').split(/\s+/).includes(word);

// All coordinates use Verovio's inner viewBox (tenths of page units), with
// page margins added exactly once. The transient XML tree is not retained.
export function indexPage(svg, number) {
  if (!svg || svg.length > SCORE_LIMIT) throw new Error('SCORE_LAYOUT');
  const doc = typeof DOMParser === 'function'
    ? new DOMParser().parseFromString(svg, 'image/svg+xml') : parseScoreDom(svg);
  if (doc.getElementsByTagName('parsererror').length) throw new Error('SCORE_LAYOUT');
  const inner = doc.getElementsByTagName('svg')[1];
  const box = inner?.getAttribute('viewBox')?.split(/\s+/).map(Number);
  if (!(box?.[2] > 0 && box[3] > 0 && box.every(Number.isFinite))) throw new Error('SCORE_LAYOUT');
  const page = { number, width:box[2], height:box[3], bars:[] };
  let dx = 0, dy = 0, row = -1;
  function visit(node, bar, note) {
    const type = node.localName;
    if (type === 'g') {
      if (has(node, 'bounding-box')) return;
      if (has(node, 'page-margin')) {
        const offset = translation(node);
        dx = Number(offset?.[1] || 0); dy = Number(offset?.[2] || 0);
      }
      if (has(node, 'system')) ++row;
      if (has(node, 'measure')) {
        bar = {
          id:node.getAttribute('id'), page:number, row, heads:[],
          left:Infinity, top:Infinity, right:-Infinity, bottom:-Infinity,
        };
        page.bars.push(bar);
      }
      if (bar && (has(node,'note') || has(node,'rest') || has(node,'mRest'))) note = node.getAttribute('id');
    } else if (bar && type === 'path' && has(node.parentNode, 'staff')) {
      const line = /^M([-\d.]+) +([-\d.]+) L([-\d.]+) +([-\d.]+)$/.exec(node.getAttribute('d'));
      if (line && line[2] === line[4]) {
        bar.left = Math.min(bar.left, dx + +line[1]); bar.right = Math.max(bar.right, dx + +line[3]);
        bar.top = Math.min(bar.top, dy + +line[2]); bar.bottom = Math.max(bar.bottom, dy + +line[4]);
      }
    } else if (bar && note && type === 'use') {
      const rest = has(node.parentNode,'rest') || has(node.parentNode,'mRest');
      if (rest || has(node.parentNode,'notehead')) {
        const offset = translation(node);
        if (offset) {
          const glyph = node.getAttribute('xlink:href') || node.getAttribute('href') || '';
          const center = glyph.startsWith('#E0A2') ? 145 : 110;
          bar.heads.push({ id:note, x:dx + +offset[1] + center, y:dy + +offset[2], rest });
        }
      }
    }
    for (let item = node.firstChild; item; item = item.nextSibling) {
      if (item.nodeType === 1) visit(item, bar, note);
    }
  }
  visit(inner);
  if (!page.bars.length) throw new Error('SCORE_LAYOUT');
  for (const bar of page.bars) {
    if (!(bar.right > bar.left && bar.top <= bar.bottom)) throw new Error('SCORE_LAYOUT');
    // Also give one-line percussion staves a usable pointer height.
    bar.top -= 260;
    bar.bottom += 260;
  }
  return page;
}
