const server = Deno.env.get("SUPABASE_URL");
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const app = (Deno.env.get("VK_ID_APP_ID") ?? "54979492").trim();
const vk = /^\d{4,15}$/.test(app) ? app : "";
const sites = ["https://newrabota.site","https://new-rabota.ru","https://www.new-rabota.ru"];
const enc = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,"0")).join("");
const digest = async s => hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));
function normalize(value) {
  let s = value.trim().toLowerCase();
  if (/^[+()\d\s-]+$/.test(s)) {
    s=s.replace(/[()\s-]/g,"");
    if (/^[78]\d{10}$/.test(s)) s="+7"+s.slice(1);
    return /^\+[1-9]\d{7,14}$/.test(s)?s:"";
  }
  return /^(?:[a-zа-яё][a-zа-яё0-9._-]{3,39}|[^\s@]+@[^\s@]+\.[^\s@]+)$/u.test(s)?s:"";
}
async function derive(password,salt) {
  const material=await crypto.subtle.importKey("raw",enc.encode(password),"PBKDF2",false,["deriveBits"]);
  const hash=await crypto.subtle.deriveBits({name:"PBKDF2",salt:enc.encode(salt),iterations:600000,hash:"SHA-256"},material,256);
  return salt+":"+hex(hash);
}
Deno.serve(async req=>{
 const origin=req.headers.get("origin")||"";
 const headers={"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin",
 "Access-Control-Allow-Origin":sites.includes(origin)?origin:sites[0],
 "Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS"};
 const send=(data,status=200)=>new Response(JSON.stringify(data),{headers,status});
 const fail=error=>send({error});
 if(origin&&!sites.includes(origin)) return send({},403);
 if(req.method==="OPTIONS") return send({});
 if(!req.headers.get("apikey"))return send({error:"input"},401);
 if(req.method!=="POST" || !(req.headers.get("content-type")||"").startsWith("application/json")) return send({},400);
 try {
  if(Number(req.headers.get("content-length"))>8192) return fail("input");
  const raw=await req.text(); if(raw.length>8192) return fail("input");
  const b=JSON.parse(raw), op=b.action;
  if(op==="config") return send({vk});
  if(!["login","register","link","methods","vk","vklink"].includes(op))return fail("input");
  const sess=typeof b.session==="string"?b.session:"";
  const ip=(req.headers.get("x-forwarded-for")||"").split(",")[0].trim();
  const ipkey=await digest(ip||"unknown");
  let subj="";
  async function rpc(operation,proof=null) {
    const r=await fetch(server+"/rest/v1/rpc/nr_access_v1",{method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json"},
      body:JSON.stringify({op:operation,subj,ipkey,proof,sess}),signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error("db");
    return r.json();
  }
  if(op==="methods")return send({...await rpc("methods"),vkApp:vk});
  if(op==="vk"||op==="vklink"){
    if(!vk||!sites.slice(0,2).includes(origin)||!b.code||!b.device_id||!/^[A-Za-z0-9_-]{64}$/.test(b.verifier)||!/^[A-Za-z0-9_-]{48}$/.test(b.state))return fail("vk");
    subj=await digest("vk:"+ip);
    if(!(await rpc("guard")).ok)return fail("limit");
    const r=await fetch("https://id.vk.ru/oauth2/auth",{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({grant_type:"authorization_code",client_id:vk,redirect_uri:origin+"/cabinet.html",
      code:b.code,device_id:b.device_id,code_verifier:b.verifier,state:b.state})});
    if(!r.ok)return fail("vk");
    const v=await r.json();
    if(!v.access_token||v.error||!(/^[1-9]\d{0,18}$/.test(String(v.user_id)))||(v.state&&v.state!==b.state))return fail("vk");
    subj="vk:"+await digest(vk+":"+v.user_id);
    return send(await rpc(op));
  }
  if(typeof b.login!=="string"||b.login.length>160||typeof b.password!=="string"||b.password.length>128||b.password.trim().length<12)return fail("input");
  const login=normalize(b.login); if(!login)return fail("input");
  subj="password:"+await digest("nr-login-v1:"+login);
  if(!(await rpc("guard")).ok)return fail("limit");
  const stored=op==="login"?(await rpc("lookup")).hash:null;
  const salt=stored?stored.slice(0,32):hex(crypto.getRandomValues(new Uint8Array(16)));
  const proof=await derive(b.password,salt);
  if(op==="login"){
    const expected=stored||"0".repeat(97);
    let diff=0;for(let i=0;i<97;i++)diff|=expected.charCodeAt(i)^proof.charCodeAt(i);
    if(diff||!stored)return fail("invalid");
  }
  return send(await rpc(op,proof));
 } catch {return send({error:"unavailable"},503)}
});