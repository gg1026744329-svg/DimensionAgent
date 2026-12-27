// A local MCP server used in both the native provider loop and stdio tests.
import {createInterface} from 'node:readline';
for await(const line of createInterface({input:process.stdin})){
  const {method,id,params={}}=JSON.parse(line);
  if(id==null)continue;
  const send=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
  const error=()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32602,message:'fixture refused'}})+'\n');
  switch(method){
    case 'initialize':
      send({protocolVersion:params.protocolVersion,serverInfo:{name:'resources',version:'1'},capabilities:{tools:{},resources:{}}});
      break;
    case 'tools/list':
      if(params.cursor==='T2')send({tools:[{name:'inspect',inputSchema:{type:'object'},annotations:{readOnlyHint:true}}]});
      else send({tools:[{name:'change',inputSchema:{type:'object'},annotations:{destructiveHint:true}}],nextCursor:'T2'});
      break;
    case 'tools/call':
      send({content:[{type:'text',text:params.name==='inspect'?'inspected':'write_called'}]});
      break;
    case 'resources/list':
      if(params.cursor==='R2')send({resources:[{uri:'notes://work/2',name:'second'}]});
      else send({resources:[{uri:'notes://work/1',name:'first',mimeType:'text/plain'}],nextCursor:'R2'});
      break;
    case 'resources/templates/list':
      send({resourceTemplates:[{uriTemplate:'notes://work/{id}',name:'work note'}]});break;
    case 'resources/read':
      if(params.uri!=='notes://work/1'){error();break;}
      send({contents:[{uri:params.uri,mimeType:'text/plain',text:'前🐟后'},
        {uri:'notes://binary',mimeType:'image/png',blob:'AAECAwQ='}]});break;
    default:error();
  }
}
