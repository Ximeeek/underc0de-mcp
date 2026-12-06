import assert from 'node:assert/strict';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/** Live acceptance only. No captured post text, profile paths, cookies or raw errors enter the report. */
type Metadata=Record<string,string|number|boolean|null|string[]>;
type Check={name:string;status:'passed'|'skipped'|'restricted'|'failed'|'blocked'|'not_run';code?:string;metadata?:Metadata};
class LiveFailure extends Error {constructor(readonly code:string){super(code);}}
const root=fileURLToPath(new URL('../',import.meta.url));
const client=new Client({name:'underc0de-live-acceptance',version:'0.1.0'});
const environment=Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined));
const configuredInterval=Number(environment.UNDERC0DE_REQUEST_INTERVAL_MS??1500);
const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../dist/cli.js',import.meta.url)),'serve'],cwd:root,stderr:'pipe',env:{...environment,UNDERC0DE_CACHE_TTL_MS:'300000'}});
let stderrBytes=0, stdioConnected=false; transport.stderr?.on('data',chunk=>{stderrBytes+=Buffer.byteLength(chunk);});
const checks:Check[]=[];
const blockedCodes=new Set(['CHALLENGE_REQUIRED','ACCESS_DENIED','LOGIN_REQUIRED','RATE_LIMITED','UPSTREAM_UNAVAILABLE','BROWSER_NOT_FOUND','BROWSER_START_FAILED','BROWSER_NOT_ATTACHABLE','SESSION_BUSY','CAMOUFOX_NOT_INSTALLED','CAMOUFOX_START_FAILED','HTML_SOLVER_UNAVAILABLE','HTML_SOLVER_FAILED','HTML_SOLVER_TIMEOUT']);
const safeCode=(error:unknown)=>error instanceof LiveFailure?error.code:error instanceof assert.AssertionError?'ASSERTION_FAILED':'PROTOCOL_OR_INSTALLATION_ERROR';
async function call(name:string,args:Record<string,unknown>={}) {
  const result=await client.callTool({name,arguments:args},undefined,{timeout:Math.max(120_000,loadConfig(environment).htmlSolverTimeoutMs+10_000)});
  const payload=result.structuredContent as {ok:boolean;data:any;error?:{code?:unknown}}|undefined;
  if(!payload) throw new LiveFailure('MISSING_STRUCTURED_RESULT');
  if(payload.ok!==true) {const code=payload.error?.code; throw new LiveFailure(typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(code)?code:'UNCLASSIFIED_TOOL_ERROR');}
  if(result.isError) throw new LiveFailure('INCONSISTENT_TOOL_RESULT');
  return payload.data;
}
function sourceMetadata(source:any):Metadata {
  const encoding=typeof source?.encoding==='string'&&/^[a-z0-9_-]{1,32}$/i.test(source.encoding)?source.encoding:'unreported';
  const mode=['http','browser_navigation','existing_document','browser_fetch','solver_html'].includes(source?.transport)?source.transport:'unreported';
  const httpStatus=Number.isInteger(source?.httpStatus)&&source.httpStatus>=100&&source.httpStatus<=599?source.httpStatus:null;
  return {cacheHit:source?.cacheHit===true,encoding,transport:mode,httpStatus};
}
let boards:any[]=[], chosenBoard:any, listing:any, topicData:any, exactPost:any, searchData:any;
let nativeSearchRestricted=false, boardTitleSearchVerified=false;
const steps:{name:string;run:()=>Promise<{metadata?:Metadata;skip?:string}|void>}[]=[
  {name:'real child-process stdio initialization and tool discovery',run:async()=>{
    if(!Number.isInteger(configuredInterval)||configuredInterval<1500) throw new LiveFailure('SMOKE_INTERVAL_MUST_BE_AT_LEAST_1500_MS');
    await client.connect(transport); stdioConnected=true; const result=await client.listTools();
    for(const name of ['forum_status','list_boards','list_topics','read_topic','read_post','search_forum','search_board_titles','recent_posts','research_plan','session_status']) assert.ok(result.tools.some(tool=>tool.name===name));
    return {metadata:{tools:result.tools.length}};
  }},
  {name:'research resource prompt and explicitly offline plan',run:async()=>{
    const resource=await client.readResource({uri:'underc0de://research-guide'}); assert.ok(resource.contents.length);
    const prompt=await client.getPrompt({name:'research_topic',arguments:{topic:'XSS IDOR API'}}); assert.equal(prompt.messages[0]?.role,'user');
    const plan=await call('research_plan',{topic:'XSS IDOR API'}); assert.equal(plan.liveFindings,false); assert.ok(plan.queries.length<=16);
    return {metadata:{curatedQueries:plan.queries.length,liveFindings:false}};
  }},
  {name:'actual live forum directory access',run:async()=>{
    const result=await call('forum_status',{fresh:true}); assert.equal(result.accessVerified,true); assert.ok(result.publicBoards>0);
    return {metadata:{publicBoards:result.publicBoards,...sourceMetadata(result.source)}};
  }},
  {name:'live public board discovery without fixed fixture IDs',run:async()=>{
    const result=await call('list_boards',{fresh:false}); assert.ok(Array.isArray(result.boards)&&result.boards.length>0);
    boards=[...result.boards].sort((a,b)=>{
      const score=(board:any)=>/web/i.test(board.name)?0:/vulnerab|bugs|exploits/i.test(board.name)?1:/seguridad|hacking/i.test(board.name)?2:3;
      return score(a)-score(b);
    });
    assert.ok(boards.every(board=>typeof board.url==='string'&&new URL(board.url).hostname==='underc0de.org'));
    return {metadata:{publicBoards:boards.length,...sourceMetadata(result.source)}};
  }},
  {name:'browse one dynamically discovered nonempty board',run:async()=>{
    let attempted=0;
    for(const board of boards.slice(0,3)) {
      attempted++; const result=await call('list_topics',{board:board.url,fresh:false});
      if(result.topics.length) {chosenBoard=board;listing=result;break;}
    }
    assert.ok(chosenBoard&&listing?.topics.length>0,'The bounded sample must contain a readable nonempty board');
    return {metadata:{boardsAttempted:attempted,topics:listing.topics.length,nativeContinuation:listing.pagination.nextOffset!==null,...sourceMetadata(listing.source)}};
  }},
  {name:'board continuation follows the returned native offset',run:async()=>{
    const next=listing.pagination.nextOffset;
    if(next===null) return {skip:'NO_NATIVE_BOARD_CONTINUATION'};
    const result=await call('list_topics',{board:chosenBoard.url,start:next,fresh:false}); assert.equal(result.pagination.offset,next); assert.ok(result.topics.length>0);
    return {metadata:{offset:next,topics:result.topics.length,...sourceMetadata(result.source)}};
  }},
  {name:'read a dynamically discovered topic with attributable message IDs',run:async()=>{
    const candidate=listing.topics[0]; assert.ok(candidate?.url);
    topicData=await call('read_topic',{topic:candidate.url,fresh:false,maxContentChars:100});
    assert.ok(topicData.messages.length>0); assert.equal(topicData.coverage.threadModel,'flat_chronological'); assert.equal(topicData.coverage.replyParentsKnown,false);
    assert.ok(topicData.messages.every((message:any)=>Number.isSafeInteger(message.id)&&message.id>0&&typeof message.url==='string'));
    return {metadata:{messages:topicData.messages.length,exactIdsAvailable:true,completeTopic:topicData.coverage.completeTopic===true,...sourceMetadata(topicData.source)}};
  }},
  {name:'verify the exact message returned by the live topic',run:async()=>{
    const target=topicData.messages[0];
    exactPost=await call('read_post',{topic:target.url,fresh:false,maxContentChars:100});
    assert.equal(exactPost.selection,'exact_message'); assert.equal(exactPost.message.id,target.id); assert.equal(exactPost.message.published.timeZone,null);
    return {metadata:{exactMessageVerified:true,contentCharacters:exactPost.message.body.coverage.contentCharactersTotal,...sourceMetadata(exactPost.source)}};
  }},
  {name:'recover a second character window only when the live message needs one',run:async()=>{
    const next=exactPost.message.body.coverage.nextContentOffset;
    if(next===null) return {skip:'SAMPLE_MESSAGE_FITS_FIRST_WINDOW'};
    const result=await call('read_post',{topic:exactPost.message.url,contentOffset:next,maxContentChars:100,fresh:false});
    assert.equal(result.message.id,exactPost.message.id); assert.equal(result.message.body.coverage.contentOffset,next);
    assert.ok(result.message.body.coverage.returnedContentCharacters>0);
    return {metadata:{contentOffset:next,returnedCharacters:result.message.body.coverage.returnedContentCharacters}};
  }},
  {name:'bounded batch comparison retains live source provenance',run:async()=>{
    const result=await call('read_topics',{topics:[topicData.url],fresh:false,maxContentChars:100});
    assert.equal(result.requested,1); assert.equal(result.attempted,1); assert.equal(result.results[0]?.ok,true); assert.ok(result.results[0]?.data.source.url);
    return {metadata:{attempted:result.attempted,pagesPerTopic:result.coverage.pagesPerTopic}};
  }},
  {name:'reference extraction stays inert and cites the actual source messages',run:async()=>{
    const result=await call('extract_references',{topic:topicData.url,fresh:false,maxItems:10,maxCodeChars:100});
    assert.ok(Array.isArray(result.items)); assert.equal(result.coverage.externalUrlsFetched,false); assert.equal(result.coverage.codeExecuted,false);
    assert.ok(result.items.every((item:any)=>Number.isSafeInteger(item.sourceMessageId)&&typeof item.sourceUrl==='string'));
    return {metadata:{references:result.items.length,externalUrlsFetched:false,codeExecuted:false}};
  }},
  {name:'bounded live board-title search is explicit and nonexhaustive',run:async()=>{
    const result=await call('search_board_titles',{board:chosenBoard.url,query:'XSS',maxPages:1,maxResults:10,match:'all',fresh:false});
    assert.equal(result.method,'bounded_board_title_scan'); assert.equal(result.coverage.exhaustive,false);
    assert.equal(result.coverage.nativeFullTextSearch,false); assert.equal(result.coverage.titleOnly,true);
    assert.equal(result.coverage.pagesScanned,1); assert.ok(result.coverage.distinctTopicsScanned>0);
    assert.ok(Array.isArray(result.results));
    boardTitleSearchVerified=true;
    return {metadata:{pagesScanned:result.coverage.pagesScanned,distinctTopicsScanned:result.coverage.distinctTopicsScanned,matches:result.results.length,nativeFullTextSearch:false,titleOnly:true,exhaustive:false}};
  }},
  {name:'native search returns actual rows or an explicit native no-match response',run:async()=>{
    searchData=await call('search_forum',{query:'XSS',maxSnippetChars:100,...(Number.isSafeInteger(chosenBoard.id)&&chosenBoard.id>0?{boardIds:[chosenBoard.id]}:{})});
    assert.ok(Array.isArray(searchData.results)); assert.ok(searchData.results.length>0||searchData.noResults===true); assert.equal(searchData.coverage.exhaustive,false);
    return {metadata:{results:searchData.results.length,explicitNoResults:searchData.noResults===true,...sourceMetadata(searchData.source)}};
  }},
  {name:'native search continuation follows the reported offset',run:async()=>{
    if(nativeSearchRestricted) return {skip:'NATIVE_SEARCH_RESTRICTED'};
    const next=searchData.pagination.nextOffset; if(next===null) return {skip:'NO_NATIVE_SEARCH_CONTINUATION'};
    const result=await call('search_forum',{query:'XSS',start:next,maxSnippetChars:100,...(Number.isSafeInteger(chosenBoard.id)&&chosenBoard.id>0?{boardIds:[chosenBoard.id]}:{})});
    assert.equal(result.pagination.offset,next); assert.ok(result.results.length>0);
    return {metadata:{offset:next,results:result.results.length}};
  }},
  {name:'live RSS is a bounded recent window rather than a full-site archive',run:async()=>{
    const result=await call('recent_posts',{limit:3,maxContentChars:100,fresh:true});
    assert.ok(Array.isArray(result.items)&&result.items.length<=3); assert.equal(result.coverage.recentWindowOnly,true); assert.equal(result.coverage.exhaustive,false);
    return {metadata:{items:result.items.length,recentWindowOnly:true,...sourceMetadata(result.source)}};
  }},
  {name:'server keeps stdio protocol diagnostics out of stdout',run:async()=>{assert.equal(stderrBytes,0);return {metadata:{stderrBytes}};}},
];
let failed=false;
for(const step of steps) {
  if(failed) {checks.push({name:step.name,status:'not_run'});continue;}
  try {
    const result=await step.run();
    const check:Check={name:step.name,status:result?.skip?'skipped':'passed',...(result?.skip?{code:result.skip}:{}),...(result?.metadata?{metadata:result.metadata}:{})};
    checks.push(check); console.log(JSON.stringify(check));
  } catch(error) {
    const code=safeCode(error);
    if(step.name==='native search returns actual rows or an explicit native no-match response' && ['SEARCH_VERIFICATION_REQUIRED','LOGIN_REQUIRED'].includes(code)) {
      nativeSearchRestricted=true;
      const check:Check={name:step.name,status:'restricted',code}; checks.push(check); console.log(JSON.stringify(check));
      continue;
    }
    const check:Check={name:step.name,status:blockedCodes.has(code)?'blocked':'failed',code};
    checks.push(check); console.error(JSON.stringify(check)); failed=true;
  }
}
await client.close().catch(()=>{});
if(stdioConnected) {
  const lockPresent=await access(path.join(loadConfig(environment).dataDir,'session.lock')).then(()=>true,()=>false);
  const cleanup:Check={name:'stdio disconnect releases the owned session lock',status:lockPresent?'failed':'passed',metadata:{sessionLockReleased:!lockPresent}};
  checks.push(cleanup);console.log(JSON.stringify(cleanup));if(lockPresent)failed=true;
}
const result=checks.some(check=>check.status==='blocked')?'blocked':failed?'failed':nativeSearchRestricted?'passed_with_restrictions':'passed';
const report={checkedAt:new Date().toISOString(),transport:'real_child_process_stdio',endpoint:'https://underc0de.org/foro/',result,passed:checks.filter(check=>check.status==='passed').length,restricted:checks.filter(check=>check.status==='restricted').length,skipped:checks.filter(check=>check.status==='skipped').length,notRun:checks.filter(check=>check.status==='not_run').length,coverage:{exhaustive:false,nativeSearch:nativeSearchRestricted?'restricted':searchData?'verified_response':'not_run',nativeRestrictionCountsAsSearchResult:false,boardTitleSearch:boardTitleSearchVerified?'bounded_live_titles_verified':'not_run'},cacheTtlMsForSmoke:300000,requestIntervalMs:Number.isFinite(configuredInterval)?configuredInterval:null,stderrBytes,reportContainsPostText:false,checks};
if(process.env.UNDERC0DE_LIVE_REPORT) {
  try {await writeFile(process.env.UNDERC0DE_LIVE_REPORT,JSON.stringify(report,null,2)+'\n','utf8');}
  catch {console.error(JSON.stringify({result:'failed',code:'REPORT_WRITE_FAILED'}));process.exitCode=1;}
}
console.log(JSON.stringify({result,passed:report.passed,restricted:report.restricted,skipped:report.skipped,notRun:report.notRun}));
if(!['passed','passed_with_restrictions'].includes(result)) process.exitCode=1;
