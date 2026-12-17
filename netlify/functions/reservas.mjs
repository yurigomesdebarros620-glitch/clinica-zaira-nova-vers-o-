import { getStore } from '@netlify/blobs'
import { createHmac, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto'
export const config={path:['/month','/book','/agenda/:token','/status']}
const key='calendario-v1'
function encrypt(rows,secret){
 const iv=randomBytes(12)
 const cipher=createCipheriv('aes-256-gcm',Buffer.from(secret,'hex'),iv)
 const data=Buffer.concat([cipher.update(JSON.stringify(rows)),cipher.final()])
 return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64')
}
function decrypt(value,secret){
 const data=Buffer.from(value,'base64')
 const cipher=createDecipheriv('aes-256-gcm',Buffer.from(secret,'hex'),data.subarray(0,12))
 cipher.setAuthTag(data.subarray(12,28))
 return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString())
}
// Serializa pedidos na mesma instância. O ETag protege gravações entre instâncias.
let queue=Promise.resolve()
export default function handler(req){
 if(new URL(req.url).pathname!=='/book')return handle(req)
 const response=queue.then(()=>handle(req))
 queue=response.then(()=>{},()=>{})
 return response
}
async function handle(req){
 try{
  const url=new URL(req.url),path=url.pathname
  const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex'}
  const reply=(status,data={})=>Response.json(data,{status,headers})
  const secret=(process.env.ZAIRA_CHAVE||'').trim()
  if(!/^[a-f0-9]{64}$/.test(secret))return reply(503)
  const store=getStore({name:'zaira-reservas-v1',consistency:'strong'})
  async function read(){
   const obj=await store.getWithMetadata(key,{type:'text'})
   return {rows:obj?decrypt(obj.data,secret):[],etag:obj?.etag}
  }
  if(path==='/status'){await read();return reply(200,{ok:true})}
  if(path.startsWith('/agenda/')){
   const token=createHmac('sha256',secret).update('Zaira-Agenda-Unificada-v1').digest('hex')
   const candidate=path.match(/^\/agenda\/([0-9a-f]{64})\.ics$/)
   if(!candidate||!timingSafeEqual(Buffer.from(candidate[1]),Buffer.from(token)))return reply(404)
   if(!['GET','HEAD'].includes(req.method))return reply(405)
   return new Response(req.method==='HEAD'?null:feed((await read()).rows),{headers:{...headers,'Content-Type':'text/calendar; charset=utf-8'}})
  }
  if(!['/month','/book'].includes(path)||req.method!=='POST')return reply(405)
  if(req.headers.has('origin')&&req.headers.get('origin')!==url.origin)return reply(403)
  if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return reply(415)
  const raw=await req.text()
  if(raw.length>1024)return reply(413)
  let body
  try{body=JSON.parse(raw)}catch{return reply(400)}
  const {service,staff,date,time,name,phone}=body||{}
  if(!Number.isInteger(service)||!clinic.services[service]||!Number.isInteger(staff)||!clinic.staff[staff])return reply(400)
  for(let attempt=0;attempt<5;attempt++){
   const {rows,etag}=await read()
   const busy=rows.filter(r=>r.profissional===staff).map(r=>({start:r.inicio,end:r.fim}))
   const available=d=>slots(clinic,d,service,busy)
   if(path==='/month')return reply(200,Object.fromEntries(dates(clinic).map(d=>[d,available(d).map(s=>s.time)])))
   if(typeof name!=='string'||!/^[\p{L}][\p{L} .’'-]{1,69}$/u.test(name)||typeof phone!=='string'||!/^\d{10,11}$/.test(phone))return reply(400)
   const slot=available(date).find(s=>s.time===time)
   if(!slot)return reply(409)
   const codigo=randomBytes(6).toString('hex').toUpperCase()
   const next=rows.filter(r=>Date.parse(r.fim)>Date.now()-90*86400000)
   next.push({codigo,profissional:staff,nome:name,telefone:phone,procedimento:clinic.services[service][0],inicio:slot.start,fim:slot.end,criada:new Date().toISOString().slice(0,19)})
   const result=await store.set(key,encrypt(next,secret),etag?{onlyIfMatch:etag}:{onlyIfNew:true})
   if(result.modified)return reply(200,{ok:true,ref:codigo})
  }
  return reply(409)
 }catch{return Response.json({ok:false},{status:503,headers:{'Cache-Control':'no-store'}})}
}
const clinic={
  "name": "Zaira",
  "city": "São José, SC",
  "phone": "5511993751504",
  "contact": "5548984391233",
  "staff": [
    "Dra. Marina",
    "Dra. Odara"
  ],
  "roles": [
    "Especialista em Harmonização",
    "Biomédica Esteta"
  ],
  "photos": [
    "Marina.jpg",
    "Dara.jpg"
  ],
  "times": [
    "09:00",
    "10:00",
    "11:00",
    "13:30",
    "14:30",
    "15:30",
    "16:30",
    "17:30",
    "18:30"
  ],
  "services": [
    [
      "Botox (Toxina Botulínica)",
      30,
      "Linhas de expressão"
    ],
    [
      "Preenchimento Labial",
      30,
      "Contorno e volume dos lábios"
    ],
    [
      "Preenchimento Facial",
      30,
      "Proporções e contornos do rosto"
    ],
    [
      "Bioestimulador de Colágeno",
      30,
      "Firmeza e textura da pele"
    ],
    [
      "Microagulhamento",
      30,
      "Cuidados com a textura da pele"
    ]
  ]
}
function dates(config,now=Date.now()){
 const first=Date.parse(new Date(now-10800000).toISOString().slice(0,10))
 return Array.from({length:30},(_,i)=>new Date(first+i*86400000))
 .filter(d=>d.getUTCDay()!==0).map(d=>d.toISOString().slice(0,10))
}
function slots(config,date,service,busy,now=Date.now()){
 if(!dates(config,now).includes(date))return []
 const close=Date.parse(date+(new Date(date).getUTCDay()===6?'T13':'T19')+':00:00-03:00')
 const result=[]
 for(const time of config.times){
   const start=Date.parse(date+'T'+time+':00-03:00'),end=start+config.services[service][1]*60000
   if(end<=close && start>=now+3600000 && !busy.some(b=>Date.parse(b.start)<end&&Date.parse(b.end)>start))
     result.push({time,start:new Date(start).toISOString(),end:new Date(end).toISOString()})
 }
 return result
}
const stamp=d=>new Date(d).toISOString().replace(/[-:]/g,'').slice(0,15)+'Z'
function field(s){return String(s).replaceAll('\\','\\\\').replaceAll(';','\\;').replaceAll(',','\\,').replace(/\r?\n/g,'\\n')}
function fold(s){
 let out='',n=0
 for(const ch of s){
   const bytes=Buffer.byteLength(ch)
   if(n+bytes>75){out+='\r\n ';n=1}
   n+=bytes;out+=ch
 }
 return out
}
function feed(rows){
 const title='Zaira · Todas as profissionais'
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','CALSCALE:GREGORIAN','PRODID:-//Zaira//Reservas//PT-BR','X-WR-CALNAME:'+field(title),'X-WR-TIMEZONE:America/Sao_Paulo']
 for(const r of rows){
   const modified=stamp(r.criada.replace(' ','T')+'Z')<'20261217T023325Z'?'20261217T023325Z':stamp(r.criada.replace(' ','T')+'Z')
   const label=clinic.staff[r.profissional]+' · '+r.nome+' · '+(r.procedimento||'Avaliação')
   lines.push('BEGIN:VEVENT','UID:'+(r.uid||r.codigo)+'@zaira.local','DTSTAMP:'+modified,'DTSTART:'+stamp(r.inicio),'DTEND:'+stamp(r.fim),'SUMMARY:'+field(label),'DESCRIPTION:Zaira · Reserva '+r.codigo,'SEQUENCE:1','LAST-MODIFIED:'+modified,'STATUS:CONFIRMED','END:VEVENT')
 }
 return lines.concat('END:VCALENDAR','').map(fold).join('\r\n')
}
