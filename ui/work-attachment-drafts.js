// Per-window references to uploads in Work. Original bytes stay in the native
// attachment service. A lost browser File must be explicitly selected again.
const prefix='dimension.work.attachment-draft.v1.';
export const fileRefs=rows=>(Array.isArray(rows)?rows:[]).flatMap(row=>{
  if(!row||typeof row.name!=='string')return [];
  const fileId=/^[a-f0-9]{32}$/.test(row.fileId||'')?row.fileId:'';
  const id=/^[A-Za-z0-9_-]{4,64}$/.test(row.id||'')?row.id:'';
  return fileId||id?[{name:row.name,...(fileId?{fileId}:{}),...(id?{id,url:'/api/dimension/chat/images/'+id}:{})}]:[];
});
const WORK_ATTACHMENT_TAG_RE = /\[chat-image:([A-Za-z0-9_-]{4,80})\]|\[chat-file:([a-f0-9]{32}):([^\]]*)\]/g;

export function parseWorkAttachments(rawText) {
  const text = String(rawText || '');
  const attachments = [];
  let previousEnd = 0;
  for (const match of text.matchAll(WORK_ATTACHMENT_TAG_RE)) {
    const [tag, imageId, fileId, encodedName] = match;
    if (imageId) {
      attachments.push({ key: imageId, name: '参考图片',
        imageUrl: '/api/dimension/chat/images/' + encodeURIComponent(imageId) });
    } else {
      let name = '附件';
      try { name = decodeURIComponent(encodedName) || name; } catch {}
      const previous = attachments.at(-1);
      // The composer writes a preview immediately before the original image tag.
      // Older inputs may contain a stand-alone preview followed by a document.
      const imageUrl = previous?.imageUrl && !previous.downloadUrl &&
        !text.slice(previousEnd, match.index).trim() && /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico|tiff?)$/i.test(name)
        ? attachments.pop().imageUrl : '';
      attachments.push({ key: fileId, name, imageUrl, downloadUrl: '/api/dimension/chat/attachments/' + fileId });
    }
    previousEnd = match.index + tag.length;
  }
  return attachments;
}

export function workUserText(rawText) {
  return String(rawText || '').replace(WORK_ATTACHMENT_TAG_RE, '').trim();
}

// Rebuild the same local references used by the composer, without fetching
// file bytes or treating unsupported image identifiers as recoverable files.
export function recoverWorkRequest(raw) {
  const items = parseWorkAttachments(raw);
  const files = fileRefs(items.map(item => ({
    name:item.name, fileId:item.downloadUrl ? item.key : '',
    id:item.imageUrl?.split('/').pop(),
  })));
  if (files.length !== items.length || items.some((item,i) => item.imageUrl && !files[i].id)) return null;
  // Composer appends each tag on a line of its own. Keep indentation and
  // the user's trailing newline when restoring code snippets.
  const tags = Array.from(raw.matchAll(WORK_ATTACHMENT_TAG_RE), match => match[0]);
  const suffix = tags.length ? '\n' + tags.join('\n') : '';
  const text = suffix && raw.endsWith(suffix) ? raw.slice(0,-suffix.length) : items.length ? workUserText(raw) : raw;
  return {text, files};
}

export function createWorkAttachmentDrafts(storage,warning=()=>{}){
 const records=new Map();let warned=false;
 const key=(bot,run='',opening='')=>JSON.stringify([bot,run||'',run?'':opening||'']);
 const make=(bot,run,opening)=>({bot,run,opening,images:[],pending:[],stickers:[],uploading:0,serial:0});
 const owned=d=>{while(d?.moved)d=d.moved;return d};
 const nonempty=d=>!!(d&&(d.images.length||d.pending.length));
 function get(bot,run='',opening=''){
   const k=key(bot,run,opening);if(!records.has(k))records.set(k,make(bot,run,run?'':opening));
   return records.get(k);
 }
 function save(d){
   d=owned(d);if(!d?.bot||d.dropped)return;
   const k=key(d.bot,d.run,d.opening);
   try{if(!storage)throw Error('storage');
     if(nonempty(d))storage.setItem(prefix+k,JSON.stringify({images:d.images.map(({fileId,id,name,order})=>({fileId,id,name,order})),pending:d.pending.map(({token,name,size,order,uploadId,hashes,previewId})=>({token,name,size,order,uploadId,hashes,previewId}))}));
     else storage.removeItem(prefix+k);
   }catch{if(!warned){warned=true;warning()}}
 }
 try{for(let i=0;i<(storage?.length||0);i++){
   const k=storage.key(i);if(!k?.startsWith(prefix))continue;
   try{const parts=JSON.parse(k.slice(prefix.length));
     if(!Array.isArray(parts)||parts.length!==3||!parts[0]||!parts.every(p=>typeof p==='string')||key(...parts)!==k.slice(prefix.length))continue;
     const data=JSON.parse(storage.getItem(k)),d=get(...parts);d.images=(Array.isArray(data?.images)?data.images:[]).flatMap(f=>fileRefs([f]).map(ref=>({...ref,order:f.order})));
     d.pending=(Array.isArray(data?.pending)?data.pending:[]).filter(p=>typeof p?.name==='string'&&typeof p.token==='string'&&Number.isSafeInteger(p.size)&&p.size>=0)
        .map(p=>({...p,active:false,check:true}));for(const x of [...d.images,...d.pending]){
          if(!Number.isSafeInteger(x.order)||x.order<1)x.order=d.serial+1;d.serial=Math.max(d.serial,x.order);
        }d.recovered=!!d.opening;
   }catch{}
 }}catch{}
 function move(from,to){
   const d=owned(from),target=owned(to);if(!d||!target||d===target||d.dropped)return target;
   if(d.bot!==target.bot)throw Error('附件不能转到其他工作角色');
   for(const entry of [...d.images,...d.pending].sort((a,b)=>a.order-b.order))entry.order=++target.serial;
   target.images.push(...d.images.filter(f=>!target.images.some(t=>(t.fileId||t.id)===(f.fileId||f.id))));target.pending.push(...d.pending);target.uploading+=d.uploading;
   d.images=[];d.pending=[];d.uploading=0;save(target);save(d);records.delete(key(d.bot,d.run,d.opening));d.moved=target;return target;
 }
 function drop(d){d=owned(d);if(!d)return;d.images=[];d.pending=[];d.uploading=0;save(d);records.delete(key(d.bot,d.run,d.opening));d.dropped=true;}
 function begin(d,file){
   d=owned(d);let t=d.pending.find(x=>!x.active&&x.name===file.name&&x.size===file.size);
   if(!t){t={token:crypto.randomUUID(),name:file.name||'附件',size:file.size,order:++d.serial};d.pending.push(t)}
   t.active=true;d.uploading++;save(d);return t;
 }
 function finish(d,t,ref){d=owned(d);if(!d||d.dropped||!d.pending.includes(t))return;
   if(t.active)d.uploading=Math.max(0,d.uploading-1);t.active=false;
   if(ref){d.images.push(...fileRefs([ref]).map(f=>({...f,order:t.order})));d.images.sort((a,b)=>a.order-b.order);d.pending.splice(d.pending.indexOf(t),1)}save(d);
 }
 function forgetRuns(ids){
   for(const d of records.values())if(d.run && ids.has(d.run))drop(d);
 }
 return {forgetRuns,get,move,drop,save,begin,finish,owned,nonempty,
   find:(bot,run='',opening='')=>records.get(key(bot,run,opening)),
   recovered:()=>[...records.values()].filter(d=>d.recovered&&nonempty(d)),
   forgetEmpty:()=>{for(const [k,d] of records)if(!nonempty(d))records.delete(k)}};
}

export const chunkBytes=4*1024*1024;
const validId=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
export async function uploadStatus(ticket,api){
  if(!validId(ticket.uploadId))return null;
  let s;try{s=await api('/api/dimension/chat/attachments/'+ticket.uploadId+'/status');}
  catch(e){if(e?.status===404)return null;throw e;}
  const bytes=Number(s?.bytes);
  if(s?.id!==ticket.uploadId||s.name!==ticket.name||typeof s.complete!=='boolean'||
      typeof s.bytes!=='string'||!/^(0|[1-9]\d*)$/.test(s.bytes)||
      !Number.isSafeInteger(bytes)||bytes<0||bytes>ticket.size||(s.complete&&bytes!==ticket.size))
    throw Error('附件状态无法核对，原草稿已保留。');
  return {bytes,complete:s.complete};
}
async function digest(blob){
  if(!globalThis.crypto?.subtle)return '';
  const buf=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(buf),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function uploadWorkFile(file,t,api,save,makePreview) {
  const endpoint='/api/dimension/chat/attachments';
  const meta=await uploadStatus(t,api);let offset=meta?.bytes||0,reuse=!!meta;
  if(offset&&!meta.complete&&offset%chunkBytes!==0)reuse=false;
  // The browser may have lost an HTTP acknowledgement for a chunk the server wrote.
  // Check this selected file's complete existing prefix before appending any bytes.
  for(let i=0;reuse&&i<offset;i+=chunkBytes){
    const known=t.hashes?.[i/chunkBytes];
    if(!known||known!==await digest(file.slice(i,Math.min(i+chunkBytes,offset))))reuse=false;
  }
  if(!reuse){const r=await api(endpoint+'?name='+encodeURIComponent(t.name),{method:'POST'});if(!validId(r.id))throw Error('附件编号无效');
    t.uploadId=r.id;t.hashes=[];t.previewId='';offset=0;save();}
  if(!reuse||!meta.complete){
    // A reselected file can have the same verified prefix but a different suffix.
    // Generate its own visual preview before committing the original.
    t.previewId=await makePreview(file)||'';save();
    for(let i=offset;i<file.size||i===0;i+=chunkBytes){
      const end=Math.min(file.size,i+chunkBytes),blob=file.slice(i,end);
      (t.hashes||=[])[i/chunkBytes]=await digest(blob);save();
      await api(endpoint+'/'+t.uploadId+'?offset='+i+'&done='+(end===file.size?1:0),
        {method:'POST',headers:{'Content-Type':'application/octet-stream'},body:blob});
      if(end===file.size)break;
    }
  }
  return {fileId:t.uploadId,name:t.name,...(t.previewId?{id:t.previewId}:{})};
}

