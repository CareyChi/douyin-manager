// 内存内的虚构远端：不访问网络、浏览器、真实账号或本地文件。
import {crc32,deflateSync} from 'node:zlib';
// 自制 16×16 单帧、1 秒无声 H.264 测试片与像素图。不携带外部资源。
const demoClip='data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAGRbWRhdAAAAYVluEhoX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX19fX1+UlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlHZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZ2dnZaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpagAAAAkxtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAD6AABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAB2HRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAD6AAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAEAAAABAAAAAAAXRtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAAPoAAAD6FXEAAAAAAAlaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAERlbW8AAAABJ21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOdzdGJsAAAAg3N0c2QAAAAAAAAAAQAAAHNhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAHWF2Y0MBQsAK/+EABmdCwAraeQEABGjOOIAAAAAYc3R0cwAAAAAAAAABAAAAAQAAA+gAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAFHN0c3oAAAAAAAABiQAAAAEAAAAUc3RjbwAAAAAAAAABAAAAKA==';
const be32=n=>{const out=Buffer.alloc(4);out.writeUInt32BE(n);return out;};
const stanceBios=['喜欢摄影，男生勿扰','🚫男 只和姐妹互动','南的勿扰，看见就拉黑','男.的.别.关.注','不加男的，谢谢','天下男人没一个好东西'];
const stanceTitles=['男人都是垃圾系列','普信男又来了','警惕父权，不婚不育'];

function png(tone){
  const chunk=(name,bytes)=>{const body=Buffer.concat([Buffer.from(name),bytes]);return Buffer.concat([be32(bytes.length),body,be32(crc32(body))]);};
  const pixels=Buffer.alloc(8*25);
  for(let y=0;y<8;y++) for(let x=0;x<8;x++){
    const i=y*25+1+x*3,n=(x+y+tone)%4;
    pixels[i]=68+tone*17+n*6;pixels[i+1]=111+tone*12+n*12;pixels[i+2]=104+tone*9+n*7;
  }
  return 'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',Buffer.concat([be32(8),be32(8),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
const pictures=Array.from({length:8},(_,i)=>png(i));
const pic=i=>({url_list:[pictures[i%pictures.length]]});
const nowSeconds = () => Math.floor(Date.now() / 1000);
const str = x => String(x ?? '');
const fail = (status_code, status_msg='演示操作失败') => ({status_code,status_msg});
const ok = data => ({status_code:0,...data});
const DAY = 86400;
export function createDemoWorld(id = 'demo') {
  const key = encodeURIComponent(String(id));
  const self = {uid:'demo-owner-' + key,sec_uid:'demo-self-' + key,nickname:'演示账号',avatar_thumb:pic(1),signature:'本机虚构数据'};
  const people = new Map(), byUid = new Map(), items = new Map(), following = new Set(), followers = new Set();
  const work = new Set(), like = new Set(), collect = new Set(), watchlater = new Set(), folders = new Map(), membership = new Map();
  const epoch = nowSeconds();
  for (let i=1;i<=1600;i++) {
    const sec_uid = 'demo-u-' + i, uid = String(7000000+i);
    const u = {sec_uid,uid,avatar_thumb:pic(i),nickname:'演示用户 ' + i + (i%29===0 ? ' 每天坚持训练和拉伸的长昵称' : ''), signature:i % 29 === 0 ? '热爱训练，只宠女粉' : i % 41 === 0 ? '脾气不好，玻璃心\n小号：@演示用户 '+(i+1)+'\n日常分享' : i % 17 === 0 ? stanceBios[i / 17 % stanceBios.length] : i % 13 === 0 ? '新品体验与分享' : '日常记录 ' + i,
      aweme_count:i % 9 === 0 ? 0 : 3, follower_count:i % 997,
      secret:i % 7 === 0 ? 1 : 0, user_canceled:i % 43 === 0 ? 1 : 0, is_ban:i % 47 === 0 ? 1 : 0,
      enterprise_verify_reason:i % 11 === 0 ? '演示企业认证' : '', with_commerce_entry:i % 31 === 0 ? 1 : 0,
      punish_remind_info:i % 53 === 0 ? {ban_type:2,prompt_bar:{content:'该账号已被禁言'}} : i % 59 === 0 ? {ban_type:2,punish_title:'违规处罚说明',prompt_bar:{content:'该用户被禁止关注'}} : null};
    people.set(sec_uid,u); byUid.set(uid,sec_uid);
    if (i<=1500) following.add(sec_uid);
    if (i%4===0 || i>1500) followers.add(sec_uid);
  }
  for (let i=1;i<=4;i++) folders.set(String(i),{collects_id_str:String(i),collects_name:['旅途','手作','风景','待整理'][i-1],status:1});
  for (let i=1;i<=600;i++) {
    const aweme_id=String(8100000+i), author=i<=320 ? self : people.get('demo-u-'+i);
    const status={private_status:i<=320 ? i%3 : 0,is_delete:i>320 && i%37===0 ? 1 : 0};
    const a = {aweme_id,aweme_type:i%5===0 ? 68 : 0,desc:'演示作品 '+i,create_time:epoch-i*3600,author:{sec_uid:author.sec_uid,nickname:author.nickname},
      status,images:i%5===0?[pic(i),pic(i+1)]:undefined,video:{cover:pic(i),duration:1000,play_addr:i%5===0?undefined:{url_list:[demoClip]}},statistics:{play_count:i*71,digg_count:i*7,comment_count:i%23,collect_count:i%39,share_count:i%13}};
    items.set(aweme_id,a);
    if(i<=320) work.add(aweme_id);
    if(i>=150 && i<=530) like.add(aweme_id);
    if(i>=250) {collect.add(aweme_id); if(i%5!==0) membership.set(aweme_id,String(1+i%4));}
    if(i%2===0) watchlater.add(aweme_id);
  }
  return {self,people,byUid,items,following,followers,work,like,collect,watchlater,folders,membership,epoch,nextFolder:5};
}
function pagination(source,params,keys,pageSize=20) {
  const start=Number(params[keys.input] ?? 0), count=Number(params.count ?? pageSize);
  if (!Number.isSafeInteger(start) || start<0 || !Number.isSafeInteger(count) || count<1 || count>1000) return fail(-1,'分页参数无效');
  const end=Math.min(start+count,source.length);
  return ok({[keys.rows]:source.slice(start,end),has_more:end<source.length ? 1 : 0,[keys.next]:end<source.length ? end : 0});
}
export function demoSession(opts={}) {
  const w = opts.world ?? createDemoWorld(opts.id);
  const closeHandlers=new Set();
  let closed=false;
  const getUser = (key,detail=false) => {
    const u=w.people.get(key);
    if(!u) return null;
    const i=Number(key.split('-').at(-1)), outgoing=w.following.has(key), incoming=w.followers.has(key);
    return {...u,follow_status:outgoing ? (incoming ? 2 : 1) : 0,follower_status:incoming ? 1 : 0,
      // 故意模拟关注列表与资料作品数不一致。
      aweme_count:detail ? u.aweme_count : i % 10 === 0 ? 0 : 888};
  };
  const item = key => {const a=w.items.get(key); return {...a, collects_id:w.membership.get(key) ?? ''};};
  const folder = f => ({...f,total_number:[...w.membership.values()].filter(x=>x===f.collects_id_str).length});
  const transport={
    isDemo:true,
    async request(method,path,{query={},body={},beforeSend}={}) {
      if (closed) {const err=new Error('演示会话已断开');err.kind='login';throw err;}
      const q=query instanceof URLSearchParams ? Object.fromEntries(query) : query || {};
      let b=body || {};
      if (typeof b==='string') {try {b=JSON.parse(b);} catch {b=Object.fromEntries(new URLSearchParams(b));}}
      if (b instanceof URLSearchParams) b=Object.fromEntries(b);
      const p={...q,...b};
      if(method.toUpperCase()==='POST' && path!=='/aweme/listcollection/')beforeSend?.();
      switch (method.toUpperCase()+' '+path) {
        case 'GET /user/profile/self/': return ok({user:{...w.self,aweme_count:w.work.size,follower_count:w.followers.size,following_count:w.following.size,favoriting_count:w.like.size}});
        case 'GET /user/profile/other/': {
          const u=getUser(str(p.sec_user_id),true);
          if(!u || u.user_canceled) return fail(3170,'演示账号已注销或不存在');
          if(u.is_ban) return fail(9,'演示账号已封禁');
          return ok({user:u});
        }
        case 'GET /user/following/list/':
        case 'GET /user/follower/list/': {
          if(String(p.sec_user_id)!==w.self.sec_uid || String(p.user_id)!==w.self.uid) return fail(3170);
          const fs=path==='/user/follower/list/';
          if(str(p.source_type)!=='1'||str(p.count)!=='20'||(!fs&&str(p.is_top)!=='1')||(fs&&p.is_top!=null))return fail(-1,'演示分页参数无效');
          const page=pagination([...(fs?w.followers:w.following)],p,{input:'max_time',next:'min_time',rows:fs?'followers':'followings'});
          const k=fs?'followers':'followings'; if(page[k]) page[k]=page[k].map(x=>getUser(x));
          return page;
        }
        case 'GET /aweme/post/':
        case 'GET /aweme/favorite/': {
          const liked=path==='/aweme/favorite/';
          if (str(p.sec_user_id)===w.self.sec_uid) return pagination([...(liked?w.like:w.work)].map(item),p,{input:'max_cursor',next:'max_cursor',rows:'aweme_list'});
          if(liked) return fail(3170);
          const u=getUser(str(p.sec_user_id),true); if(!u) return fail(3170);
          const i=Number(u.sec_uid.split('-').at(-1)), days=i%6===0 ? 180 : i%40;
          const rows=Array.from({length:u.aweme_count},(_,j)=>({aweme_id:'demo-post-'+i+'-'+j,aweme_type:0,
            desc:j===0?'演示置顶作品':i%23===0&&j<4?stanceTitles[j-1]:i%29===0&&j<4?'女孩子就该被宠爱 #女性力量':'演示作品 '+j,author:u,create_time:w.epoch-(j===0?400:days+j)*DAY,video:{cover:pic(i),duration:1000,play_addr:{url_list:[demoClip]}},statistics:{}}));
          return pagination(rows,p,{input:'max_cursor',next:'max_cursor',rows:'aweme_list'});
        }
        case 'GET /aweme/detail/': {
          const a=w.items.get(str(p.aweme_id));
          return ok({aweme_detail:!a||a.status?.is_delete?null:item(str(p.aweme_id))});
        }
        case 'POST /aweme/listcollection/': return {...pagination([...w.collect].map(item),p,{input:'cursor',next:'cursor',rows:'aweme_list'}),invalid_item_count:[...w.collect].filter(k=>w.items.get(k)?.status?.is_delete===1).length};
        case 'GET /collects/list/': return pagination([...w.folders.values()].map(folder),p,{input:'cursor',next:'cursor',rows:'collects_list'});
        case 'GET /collects/video/list/': {
          const f=str(p.collects_id); if(!w.folders.has(f)) return fail(3170);
          return pagination([...w.collect].filter(k=>w.membership.get(k)===f).map(item),p,{input:'cursor',next:'cursor',rows:'aweme_list'});
        }
        case 'GET /watchlater/list/': return pagination([...w.watchlater].map(item),p,{input:'offset',next:'offset',rows:'items'});
        case 'POST /commit/follow/user/': {
          const k=w.byUid.get(str(p.user_id)); if(!k || !['0','1'].includes(str(p.type))) return fail(-1);
          if(str(p.type)==='1') w.following.add(k); else w.following.delete(k);
          return ok({follow_status:getUser(k).follow_status});
        }
        case 'POST /remove/follower/': return w.followers.delete(str(p.sec_user_id)) ? ok({}) : fail(3170);
        case 'POST /cancel/item/digg/multi/':
        case 'POST /aweme/cancel/collect/multi/':
        case 'POST /aweme/delete/multi/':
        case 'POST /watchlater/remove/':
        case 'POST /collects/video/move/': {
          const repeated=query instanceof URLSearchParams?query.getAll('item_ids'):p.item_ids;
          const raw = p.aweme_ids ?? p.remove_item_ids ?? repeated;
          const ids=Array.isArray(raw)?raw.map(str):str(raw).split(',').filter(Boolean);
          if(!ids.length || ids.length>50) return fail(-1);
          const fatal_ids=[];
          for(const k of ids) {
            let done=false;
            if(path.includes('/digg/')) done=w.like.delete(k);
            else if(path.includes('/cancel/collect/')) {done=w.collect.delete(k); w.membership.delete(k);}
            else if(path.includes('/watchlater/')) done=w.watchlater.delete(k);
            else if(path.includes('/move/')) {done=w.collect.has(k)&&w.folders.has(str(p.to_collects_id)); if(done) w.membership.set(k,str(p.to_collects_id));}
            else if(w.work.has(k) && ['0','1','2','3'].includes(str(p.action_type))) {
              done=true;
              if(str(p.action_type)==='0') { w.work.delete(k);w.items.get(k).status.is_delete=1; }
              else w.items.get(k).status.private_status=Number(p.action_type)-1;
            }
            if(!done) fatal_ids.push(k);
          }
          return ok({fatal_ids});
        }
        case 'POST /collects/maintain/': {
          let key=str(p.collects_id);
          switch(str(p.action)) {
            case '1': key=String(w.nextFolder++); w.folders.set(key,{collects_id_str:key,collects_name:str(p.collects_name),status:Number(p.secret)===1?0:1}); break;
            case '0': if(!w.folders.has(key)) return fail(3170); w.folders.get(key).collects_name=str(p.collects_name); w.folders.get(key).status=Number(p.secret)===1?0:1; break;
            case '2': if(!w.folders.delete(key)) return fail(3170); for(const [k,f] of w.membership) if(f===key) w.membership.delete(k); return ok({});
            default:return fail(-1);
          }
          return ok({collects_info:folder(w.folders.get(key))});
        }
        default: return fail(-1,'演示接口未实现');
      }
    },
    loginToken:async()=>w.self.sec_uid,
    onClose(fn) { if(closed) {fn(); return ()=>{};} closeHandlers.add(fn);return ()=>closeHandlers.delete(fn); },
    async close() { if(closed)return; closed=true;const fns=[...closeHandlers];closeHandlers.clear();for(const fn of fns)fn(); }
  };
  return transport;
}
