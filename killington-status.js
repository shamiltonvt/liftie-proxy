// Web APIs only. No user-provided URLs, cookies, code execution, or DOM needed.
const MAIN = 'https://killington.com/lifts-and-trails-status';
const SECTIONS = 'https://map.killington.com/conditions/';
const states = new Map(Object.entries({
  open:'open', closed:'closed', onhold:'hold', hold:'hold',
  expected:'expected', scheduled:'expected', forecast:'forecasted',
  forecasted:'forecasted', event:'event'
}));
const code = text => states.get(text.toLowerCase().replace(/[\s_-]/g,'')) || 'unknown';
const entities = new Map(Object.entries({
  nbsp:' ', amp:'&', quot:'"', apos:"'", lt:'<', gt:'>', ndash:'–', mdash:'—',
  rsquo:'’', lsquo:'‘', rdquo:'”', ldquo:'“', hellip:'…', hyphen:'‐',
  thinsp:' ', ensp:' ', emsp:' ', deg:'°', bull:'•', middot:'·', copy:'©', reg:'®'
}));
function clean(text = '') {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, key) => {
    if (key[0] !== '#') return entities.get(key.toLowerCase()) ?? match;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�';
  }).replace(/\s+/g,' ').trim();
}

const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
// Walk only the structured cards. Hold their parent objects until all sibling notes have arrived.
function parse(html, sections) {
  if (html.length > 15e6) throw Error('Resort report too large');
  const rows = [], stack = [{}];
  const markup = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
  const tags = /<\/?([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gi;
  for (const [token, tagName] of markup.matchAll(tags)) {
    const parent = stack.at(-1);
    if (!tagName) {
      if (parent.field) parent.field.text += token;
      continue;
    }
    const tag = tagName.toLowerCase();
    if (token[1] === '/') {
      for (let i=stack.length-1; i>0; --i) {
        if (stack[i].tag === tag) { stack.length=i; break; }
      }
      continue;
    }
    const m = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(token);
    const classes = m ? (m[1] || m[2] || m[3] || '').split(/\s+/) : [];
    const has = key => classes.includes(key);
    let {item, card, field} = parent;
    if (!sections && has('item')) item = {};
    if (sections ? has('SnowReport-Trail') && has('SnowReport-feature') : has('lift-card-top') || has('trail-card-top')) {
      card = {item, lift: Number(has('lift-card-top'))};
      rows.push(card);
    }
    if (!sections && has('item-notes') && (item || card)) {
      const owner = item || card;
      field = owner.note ??= {text:''};
    }
    if (card) {
      if (has(sections ? 'SnowReport-feature-title' : card.lift ? 'lift-name' : 'trail-name')) {
        field = card.title = {text:''};
      } else if (sections && has('SnowReport-item-status') && !card.indicator) {
        // Only the first status icon describes access. Grooming also appears on closed trails.
        field = card.indicator = {text:''};
      } else if (!sections && has('status-pill') && !card.status) {
        const state = classes.find(c => c.startsWith('status-') && c !== 'status-pill');
        card.status = code(state?.slice(7) || '');
      }
      if (!sections && /\saria-label\s*=\s*(?:"[^"]*notes|'[^']*notes)/i.test(token)) card.warning = true;
    }
    if (tag === 'br' && field) field.text += ' ';
    if (!voidTags.has(tag) && !token.endsWith('/>')) stack.push({tag,item,card,field});
  }
  const result = [];
  for (const card of rows) {
    const name = clean(card.title?.text);
    if (!name || name.length >= 120) continue;
    if (sections) result.push([name,code(clean(card.indicator?.text))]);
    else {
      const note = clean(card.item?.note?.text || card.note?.text).slice(0,450);
      result.push([name,card.lift,'',card.status || 'unknown',note || (card.warning ? 'Check the resort note.' : '')]);
    }
  }
  return result;
}

async function read(url, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      signal:controller.signal, credentials:'omit', redirect:'error',
      headers:{Accept:'text/html','Cache-Control':'no-cache'}
    });
    if (!response.ok) throw Error('Resort report HTTP ' + response.status);
    if (Number(response.headers.get('content-length')) > 15e6) throw Error('Resort report too large');
    return parse(await response.text(),url === SECTIONS);
  } finally { clearTimeout(timer); }
}

async function fetchConditions() {
  const [entries,segments] = await Promise.all([
    read(MAIN,8000), read(SECTIONS,6000).catch(() => [])
  ]);
  // Guard against partial pages, challenge responses and changed markup.
  const count = lift => new Set(entries.filter(r => r[1] === lift && r[3] !== 'unknown').map(r => r[0])).size;
  if (count(1) < 16 || count(0) < 120 || entries.length > 500) throw Error('Incomplete Killington report');
  return {kind:'Checked',at:new Date().toISOString(),entries,segments};
}

// Public, read-only resort conditions. No request data is passed through to the resort.
// Share a short burst of requests without stacking a CDN cache on top.
const REUSE_MS=8000;
let last, inflight;
export default async function handler(req,res){
 res.setHeader('Content-Type','application/json; charset=utf-8');
 res.setHeader('Access-Control-Allow-Origin','*');
 res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method!=='GET'&&req.method!=='HEAD')return res.status(405).end();
 try{
  if(!last||Date.now()-Date.parse(last.at)>=REUSE_MS){
   inflight??=fetchConditions().then(data=>last=data).finally(()=>{inflight=null});
   await inflight;
  }
  res.setHeader('Cache-Control','no-store');
  return res.status(200).end(req.method==='HEAD'?'':JSON.stringify(last));
 }catch(error){
  res.setHeader('Cache-Control','no-store');
  const reason=/^Resort report HTTP \d+$|^Incomplete Killington report$/.test(error.message)?error.message:'Report unavailable';
  return res.status(503).end(JSON.stringify({error:reason}));
 }
}
