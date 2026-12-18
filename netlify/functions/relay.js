// Bebra relay — прокси для запросов к API.
// Работает на Netlify Functions. Ключи приходят из браузера пользователя
// и нигде не сохраняются.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
};

// Список хостов, к которым разрешено ходить через этот прокси
const ALLOWED = {
  'openrouter.ai': 1,
  'text.pollinations.ai': 1,
  'api.vsegpt.ru': 1,
  'gigachat.devices.sberbank.ru': 1,
  'ngw.devices.sberbank.ru': 1
};

let gigaToken = null;
let gigaExp = 0;

function respond(status, body){
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    statusCode: status,
    headers: Object.assign({}, CORS, { 'Content-Type': 'application/json' }),
    body: text
  };
}

async function handleModels(event){
  const mode = (event.queryStringParameters && event.queryStringParameters.mode) || 'openrouter';
  if(mode === 'gigachat'){
    return respond(200, { models: ['GigaChat', 'GigaChat-Pro', 'GigaChat-Max'].map(id => ({ id, name: id })) });
  }
  try{
    const res = await fetch('https://openrouter.ai/api/v1/models');
    const j = await res.json();
    const list = (j.data || []).map(m => ({ id: m.id, name: m.name || m.id }));
    return respond(200, { models: list });
  }catch(e){
    return respond(200, { models: [] });
  }
}

async function getGigaToken(key){
  const now = Date.now();
  if(gigaToken && now < gigaExp) return gigaToken;
  const res = await fetch('https://ngw.devices.sberbank.ru:9443/api/v2/oauth', {
    method: 'POST',
    headers: {
      'Authorization': 'Basic ' + key,
      'RqUID': crypto.randomUUID(),
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json'
    },
    body: 'grant_type=client_credentials'
  });
  if(!res.ok){
    const t = await res.text().catch(() => '');
    throw new Error('Не удалось получить токен GigaChat (статус ' + res.status + '). Проверь Authorization Key. ' + t.slice(0, 200));
  }
  const j = await res.json();
  gigaToken = j.access_token;
  gigaExp = now + 25 * 60 * 1000;
  return gigaToken;
}

exports.handler = async (event) => {
  // GigaChat использует российские TLS-сертификаты, отключаем строгую проверку
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  if(event.httpMethod === 'OPTIONS'){
    return { statusCode: 204, headers: CORS, body: '' };
  }
  if(event.httpMethod === 'GET' && event.path.indexOf('/api/models') !== -1){
    return handleModels(event);
  }
  if(event.httpMethod !== 'POST'){
    return respond(405, { error: 'Method not allowed' });
  }

  let body;
  try{
    body = JSON.parse(event.body || '{}');
  }catch(e){
    return respond(400, { error: 'Некорректный JSON' });
  }
  if(!Array.isArray(body.messages)){
    return respond(400, { error: 'Нет массива messages' });
  }

  const mode = body.mode || 'openrouter';
  const payload = {
    model: body.model,
    messages: body.messages,
    temperature: typeof body.temperature === 'number' ? body.temperature : 0.8,
    max_tokens: Math.min(body.maxTokens || 700, 800)
  };

  try{
    if(mode === 'gigachat'){
      const key = body.apiKey;
      if(!key) return respond(401, { error: 'Нужен Authorization Key из GigaChat API (developers.sber.ru)' });
      const token = await getGigaToken(key);
      const res = await fetch('https://gigachat.devices.sberbank.ru/api/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify(payload)
      });
      const text = await res.text();
      return respond(res.status, text);
    }

    let base = (body.base || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    let host = '';
    try{ host = new URL(base).hostname; }catch(e){ return respond(400, { error: 'Плохой адрес base' }); }
    if(!ALLOWED[host]){
      return respond(403, { error: 'Хост ' + host + ' не в белом списке этого прокси' });
    }
    const headers = { 'Content-Type': 'application/json' };
    if(body.apiKey) headers['Authorization'] = 'Bearer ' + body.apiKey;
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    return respond(res.status, text);
  }catch(e){
    return respond(500, { error: 'Ошибка прокси: ' + e.message });
  }
};
