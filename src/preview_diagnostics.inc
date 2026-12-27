// Diagnostics exist only in this isolated, transient inspection response.
static constexpr std::string_view inspect_script = R"HTML(<script>
(()=>{
  const issues=[];
  function record(s){
    if(issues.length<5){
      const text=String(s).slice(0,160);
      if(!issues.includes(text))issues.push(text)
    }
  }
  addEventListener('error',e=>record(e.message||'resource failed: '+(e.target?.tagName||'unknown')),true);
  addEventListener('unhandledrejection',e=>record(e.reason?.message||e.reason));
  const logError=console.error.bind(console);
  console.error=(...args)=>{record(args[0]);logError(...args)};
  const round=x=>Math.round(x*10)/10;
  const rect=b=>[b.x,b.y,b.width,b.height].map(round);
  let baseline=null,previous=null,samples=0,moving=0,mostChanged=0,first=0,last=0;
  const changed=new Set();
  const visibleNodes=()=>[...document.querySelectorAll('svg :is(g,path,ellipse,circle,rect,use,polygon,line,polyline,image,text),[style*=transform]')]
       .slice(0,1400).filter(el=>!el.closest('defs,clipPath,mask,symbol,pattern'));
  function sample(){
    const nodes=visibleNodes();
    const here=[];
    const now=performance.now();
    for(let i=0;i<nodes.length;i++){
      const el=nodes[i],m=el.getScreenCTM?.();
      const values=m?[m.a,m.b,m.c,m.d,m.e,m.f].map(round):[getComputedStyle(el).transform];
      const signature=values.join(',')+':'+rect(el.getBoundingClientRect()).join(',')+':'+(el.getAttribute('d')||'').slice(0,256);
      here.push(signature);
      if(previous && previous[i]!==signature){
        if(el.id && changed.size<15)changed.add(el.id.slice(0,35));
      }
    }
    if(!baseline){baseline=here;first=now}
    if(previous) {
      const n=here.filter((v,i)=>v!==previous[i]).length;
      if(n)moving++;
      mostChanged=Math.max(mostChanged,n)
    }
    last=now;previous=here;samples++;
  }
  // Inspect the live document tree, not the source. Inactive templates and
  // independent shadow roots do not share its ID namespace. Never interpolate
  // a page-provided ID into a selector or return markup in the diagnostic.
  function checkIds(){
    const nodes=document.querySelectorAll('[id]'),seen=new Map(),examples=[];
    const limit=Math.min(nodes.length,8192);
    let groups=0;
    for(let i=0;i<limit;i++){
      const el=nodes[i],id=Element.prototype.getAttribute.call(el,'id');
      if(!id)continue;
      const tag=typeof el.localName==='string'?el.localName.slice(0,24):'?';
      const prev=seen.get(id);
      if(!prev){seen.set(id,{first:tag,count:1});continue}
      prev.count++;
      if(prev.count!==2)continue;
      groups++;
      if(examples.length<4){
        const label=/^[\p{L}\p{N}_.:-]{1,48}$/u.test(id)?id:'[id]';
        examples.push({id:label,first:prev.first,next:tag});
      }
    }
    return {...(groups?{duplicateIds:{groups,examples}}:{}),...(nodes.length>limit?{idScanLimited:limit}:{})};
  }
  // Advisory only. Compare visible, axis-aligned text within each SVG,
  // never against the viewport (a report may legitimately scroll).
  // Return small ordinal references instead of arbitrary page text.
  function documentLayout(){
    const texts=document.querySelectorAll('svg text'),tables=document.querySelectorAll('table');
    const seen=new Map(),examples=[];
    const note=(kind,i,j)=>{if(examples.length<4)examples.push(j?[kind,i,j]:[kind,i])};
    const hidden=s=>s==='hidden'||s==='clip';
    const visible=e=>e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})??true;
    let clippedLabels=0,overlappingLabels=0,clippedTables=0;
    for(let i=0;i<Math.min(256,texts.length);i++){
      const el=texts[i],svg=el.ownerSVGElement;
      if(!svg||el.closest('defs,clipPath,mask,symbol,pattern')||!visible(el))continue;
      const b=el.getBoundingClientRect(),m=el.getScreenCTM?.();
      if(b.width<2||b.height<2||!m||Math.abs(m.b)>.001||Math.abs(m.c)>.001)continue;
      if(!seen.has(svg))seen.set(svg,{box:svg.getBoundingClientRect(),style:getComputedStyle(svg),labels:[]});
      const {box,style,labels}=seen.get(svg);
      if((hidden(style.overflowX)&&(b.left<box.left-2||b.right>box.right+2))||
         (hidden(style.overflowY)&&(b.top<box.top-3||b.bottom>box.bottom+3))){
        clippedLabels++;note('text',i+1);
      }
      for(const [n,a] of labels){
        const dx=Math.min(a.right,b.right)-Math.max(a.left,b.left),dy=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
        if(dx>3&&dy>3&&dx*dy>.25*Math.min(a.width*a.height,b.width*b.height)){
          overlappingLabels++;note('pair',n,i+1);break;
        }
      }
      labels.push([i+1,b]);
    }
    for(let i=0;i<Math.min(32,tables.length);i++){
      const table=tables[i],b=table.getBoundingClientRect();
      if(!visible(table)||!b.width||!b.height)continue;
      let el=table.parentElement,x=true,y=true;
      for(let depth=0;depth<12&&el&&el!==document.documentElement;depth++,el=el.parentElement){
        const box=el.getBoundingClientRect(),s=getComputedStyle(el);
        if(x&&hidden(s.overflowX)&&(b.left<box.left-2||b.right>box.right+2)||
           y&&hidden(s.overflowY)&&(b.top<box.top-2||b.bottom>box.bottom+2)){
          clippedTables++;note('table',i+1);break;
        }
        if(s.overflowX==='auto'||s.overflowX==='scroll')x=false;
        if(s.overflowY==='auto'||s.overflowY==='scroll')y=false;
        if(!x&&!y)break;
      }
    }
    return examples.length?{documentLayout:{clippedLabels,overlappingLabels,clippedTables,examples}}:{};
  }
  // Background images and font URLs can fail without a DOM error or a
  // broken <img>. A one-file grant cannot serve a sibling. Count only
  // resource requests actually made by CSS, not ordinary links, inactive
  // selectors, inline data, or same-document SVG fragments. Do not expose
  // the grant URL, a filename, or its query to the model.
  function linkedStyles(){
    const folder=new URL('.',location.href).href;
    let count=0;
    for(const entry of performance.getEntriesByType('resource')){
      if(entry.initiatorType!=='css'||!entry.name.startsWith(folder))continue;
      if(new URL(entry.name).pathname!==location.pathname)count++;
    }
    return count;
  }
  function measure(singleFile=false){
    const w=innerWidth,h=innerHeight,root=document.documentElement;
    const svgs=[...document.querySelectorAll('svg')].slice(0,80);
    const svg=svgs.sort((a,b)=>{const area=s=>{const box=s.getBoundingClientRect();return box.width*box.height};return area(b)-area(a)})[0];
    const bounds=svg?.getBoundingClientRect();
    let painted=null;
    if(svg)try{
      const {x,y,width,height}=svg.getBBox(),matrix=svg.getScreenCTM();
      const tl=new DOMPoint(x,y).matrixTransform(matrix),br=new DOMPoint(x+width,y+height).matrixTransform(matrix);
      painted=rect({x:tl.x,y:tl.y,width:br.x-tl.x,height:br.y-tl.y})
    }catch{}
    const focal=svg?.querySelector('[data-subject]');
    let subject=null;
    if(focal)try{
      const b=focal.getBoundingClientRect();
      subject={box:rect(b),localBox:typeof focal.getBBox==='function'?rect(focal.getBBox()):null,widthPct:round(b.width*100/w),heightPct:round(b.height*100/h),
        clipped:b.left< -1||b.top< -1||b.bottom>h+1||b.right>w+1};
    }catch{}
    // Report the specific outlying children instead of prompting a second
    // instrumented copy of the user's document. BBoxes include invisible paths.
    if(subject?.clipped)subject.outliers=[...focal.children].slice(0,100).map((el,i)=>{
      const b=el.getBoundingClientRect();
      if(!(b.width&&b.height)||(b.left>=-1&&b.top>=-1&&b.bottom<=h+1&&b.right<=w+1))return null;
      return {index:i,id:(el.id||el.tagName).slice(0,48),box:rect(b)}
    }).filter(Boolean).slice(0,5);
    const debugOverlays=Array.from(document.querySelectorAll('pre,code,button,[role="button"],[id*="debug" i],[id*="dbg" i],[data-debug]')).slice(0,64).filter(el=>{
      const b=el.getBoundingClientRect(),s=getComputedStyle(el);
      if(!b.width||!b.height||b.bottom<=0||b.top>=h||b.right<=0||b.left>=w||s.visibility==='hidden'||s.opacity==='0')return false;
      const content=el.textContent.slice(0,900);
      if(el.matches('button,[role="button"]'))return /^\s*(?:dbg|debug)\b.*\d/i.test(content);
      if(!['fixed','absolute'].includes(s.position))return false;
      return /(?:\b(?:dbg|debug|bbox|bounds|rect)\b|\b[LRBTXY]\s*-?\d{1,5}\.\d+.*\b[LRBTXY]\s*-?\d{1,5}\.\d+|(?:-?\d+\.\d+\s+){3})/i.test(content);
    }).slice(0,3).map(el=>({id:(el.id||el.tagName).slice(0,36),box:rect(el.getBoundingClientRect())}));
    const bad=visibleNodes().filter(e=>[...e.attributes].some(a=>/\b(NaN|Infinity)\b/.test(a.value))).length;
    const media=Array.from(document.images);
    const blocked=Array.from(document.querySelectorAll('button,a[href],input,select,textarea')).slice(0,36).filter(el=>{
      const b=el.getBoundingClientRect();if(b.width<1||b.height<1||b.top>=h||b.bottom<=0)return false;
      const target=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
      return !target||!el.contains(target)
    }).map(el=>el.id||el.tagName).slice(0,6);
    const linkedStyleAssets=singleFile?linkedStyles():0;
    return {viewport:[w,h],...(linkedStyleAssets?{linkedStyleAssets}:{}),horizontalOverflow:Math.max(0,root.scrollWidth-w),pageHeight:root.scrollHeight,
      svg:svg?{box:rect(bounds),contentBox:painted,subject,viewBox:svg.getAttribute('viewBox')?.slice(0,150),graphics:previous?.length,
          coverage:round(100*Math.max(0,Math.min(w,bounds.right)-Math.max(0,bounds.left))*Math.max(0,Math.min(h,bounds.bottom)-Math.max(0,bounds.top))/(w*h))}:null,
      ...checkIds(),...documentLayout(),...(debugOverlays.length?{debugOverlays}:{}),invalidGeometry:bad,blockedControls:blocked,brokenImages:media.filter(i=>i.complete&&!i.naturalWidth).length,
      animations:document.getAnimations().length,errors:issues.slice(),
      motion:{samples,ms:Math.round(last-first),movingIntervals:moving,maxChanged:mostChanged,ids:[...changed]}}
  }
  Object.defineProperty(window,'__dimensionRenderReport',{value:measure});
  addEventListener('load',()=>{
    sample();
    for(const ms of [76,164,274,402])setTimeout(sample,ms);
  },{once:true})
})();
</script>)HTML";
