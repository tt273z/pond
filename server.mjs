import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const page = readFileSync(new URL('./index.html',import.meta.url));
const db = new DatabaseSync(process.env.POND_DB || fileURLToPath(new URL('./pond.sqlite',import.meta.url)));
const capacity = 100;
const clients = new Set();
const recentlyKilled = new Map();
const passwordHash = process.env.POND_KILL_HASH || '';
const derive = promisify(scrypt);
const killSessions = new Map();
const attempts = new Map();
const sessionDuration = 5 * 60 * 1000;
let verifying = 0;

async function unlock(request,body,reply) {
  if (!/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(passwordHash)) return reply(403,{error:'鱼塘尚未设置杀鱼密码'});
  const peer = request.socket.remoteAddress;
  const local = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer);
  const address = (local && request.headers['x-real-ip']) || peer;
  const recent = (attempts.get(address) || []).filter(time=>time>Date.now()-60000);
  if (recent.length>=5 || verifying>=2) return reply(429,{error:'尝试次数过多，请稍后再试'});
  if (typeof body.password!=='string' || !body.password) return reply(400,{error:'请输入杀鱼密码'});
  recent.push(Date.now());
  attempts.set(address,recent);
  setTimeout(()=>{
    if (attempts.get(address)===recent) attempts.delete(address);
  },60000).unref();
  const [salt,hash] = passwordHash.split(':');
  verifying++;
  try {
    const candidate = await derive(body.password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
    if (!timingSafeEqual(candidate,Buffer.from(hash,'hex'))) return reply(401,{error:'杀鱼密码错误'});
  } finally {
    verifying--;
  }
  attempts.delete(address);
  const key = randomUUID();
  killSessions.set(key,Date.now()+sessionDuration);
  setTimeout(()=>killSessions.delete(key),sessionDuration).unref();
  reply(200,{key,sessionDuration});
}

db.exec('CREATE TABLE IF NOT EXISTS fish (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
db.exec("DELETE FROM fish WHERE json_type(data,'$.kind')='integer' AND json_type(data,'$.rows') IS NULL");
const insert = db.prepare('INSERT INTO fish VALUES (?,?)');
const remove = db.prepare('DELETE FROM fish WHERE id = ? RETURNING data');
const size = db.prepare('SELECT COUNT(*) AS total FROM fish');
const list = db.prepare('SELECT data FROM fish ORDER BY rowid');

function broadcast(change) {
  const event = `data: ${JSON.stringify(change)}\n\n`;
  for (const client of clients) {
    if (client.writableLength > 512000) client.destroy();
    else client.write(event);
  }
}
setInterval(()=>{
  for (const client of clients) client.write(': keepalive\n\n');
},15000).unref();

function valid(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>27) return false;
  const width = rows[0]?.length;
  return width>0 && width<=42 && rows.every(row => Array.isArray(row) && row.length===width &&
    row.every(value=>value==='.' || (Number.isInteger(value) && value>=0 && value<16))) &&
    rows.some(row=>row.some(value=>value!=='.'));
}

const server = createServer(async (request,response)=>{
  response.setHeader('Cache-Control','no-store');
  const path = request.url.split('?')[0];
  const reply = (status,body) => {
    response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    response.end(JSON.stringify(body));
  };
  if (request.method==='GET' && (path==='/' || path==='/index.html')) {
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    return response.end(page);
  }
  if (request.method==='GET' && path==='/api/pond') {
    const fish = list.all().map(row=>JSON.parse(row.data));
    response.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
    response.write(`retry: 1500\ndata: ${JSON.stringify({now:Date.now(),fish})}\n\n`);
    clients.add(response);
    response.on('close',()=>clients.delete(response));
    return;
  }
  if (request.method!=='POST' || !['/api/add','/api/unlock','/api/lock','/api/kill','/api/undo'].includes(path)) return reply(404,{error:'未找到接口'});
  if (request.headers['content-type']?.split(';')[0]!=='application/json') return reply(415,{error:'需要 JSON'});
  let body;
  try {
    let text = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      if (text.length+chunk.length>5120) return reply(413,{error:'数据太大'});
      text += chunk;
    }
    body = JSON.parse(text);
    if (!body || typeof body!=='object') throw new Error();
  } catch { return reply(400,{error:'数据格式错误'}) }
  try {
    if (path==='/api/unlock') return await unlock(request,body,reply);
    if (path==='/api/lock') {
      killSessions.delete(body.key);
      return reply(200,{});
    }
    if (path==='/api/kill') {
      if (!(killSessions.get(body.key)>Date.now())) return reply(403,{error:'请重新输入杀鱼密码'});
      const removed = typeof body.id==='string' && remove.get(body.id);
      if (!removed) return reply(404,{error:'这条鱼已被杀死'});
      const token = randomUUID();
      recentlyKilled.set(token,JSON.parse(removed.data));
      setTimeout(()=>recentlyKilled.delete(token),6000).unref();
      broadcast({kill:body.id});
      return reply(200,{token});
    }
    if (size.get().total>=capacity) return reply(409,{error:'鱼塘已满，请先腾出位置'});
    let item;
    if (path==='/api/undo') {
      item = recentlyKilled.get(body.token);
      if (!item) return reply(410,{error:'已过撤销时间'});
    } else {
      if (!valid(body.rows)) return reply(400,{error:'小鱼画稿无效'});
      item = {id:randomUUID(),rows:body.rows,born:Date.now()};
    }
    insert.run(item.id,JSON.stringify(item));
    if (path==='/api/undo') recentlyKilled.delete(body.token);
    broadcast({add:item});
    reply(201,{id:item.id});
  } catch (error) {
    console.error(error);
    reply(500,{error:'保存失败，请重试'});
  }
});
const host = process.env.HOST || '127.0.0.1';
server.listen(Number(process.env.PORT || 3000),host,()=>console.log(`http://${host}:${server.address().port}`));
