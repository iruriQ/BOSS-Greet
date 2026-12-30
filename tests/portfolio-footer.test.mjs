import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {harness,fixtureJob} from './helpers.mjs';
import {applyBuildVariant} from '../scripts/build-variant.mjs';
import {personalProfile,workflows} from './personal-workflow-fixtures.mjs';
import {facts} from './target-length-fixtures.mjs';

// Fictional URL; the real portfolio belongs only in the ignored private profile.
const footer='我的作品集里，有比简历更具体的实践呈现，期待让您进一步了解我的工作思路：https://portfolio.example';
const reserved=Array.from('\n'+footer).length;
const pass={verdict:'pass',majorErrors:[],suggestions:[]};
const draft={text:'您好，我有三年工作经验。'+facts[0].replace('，不负责独立审批','')+workflows[2].text+'使用Excel整理12家虚构门店的经营数据。期待与您交流。',evidenceIds:['E1','E2','W3']};
function setup(replies=[],personal=true){
 const requests=[];
 const h=harness(['05-runner.js','06-boss.js','06-boss-greeting.js'],{GM_xmlhttpRequest:options=>{
  requests.push(JSON.parse(options.data));const reply=replies.shift();assert.ok(reply,'Unexpected model request');
  options.onload({status:200,responseText:JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]})});
 }},{greetingTargetLength:true,personalProfile:personal?{...personalProfile,greetingFooter:footer}:null});
 h.context.job=fixtureJob;h.context.detail={postDescription:'采购询价，核对报价和交期。'};
 h.run(`config=normalizeConfig({...config,bossGreetingMode:'ai',bossGreetingUseAI:true,greetingAIEndpoint:'https://model.example/chat/completions',greetingAIModel:'mock'});sleep=async()=>{};function getHistoryKey(){return "portfolio-history"};state.running=true;`);
 return {...h,requests};
}
test('正文预留结尾和换行字数，完整文本核验后正式发送一次，链接不被当作工具名',async()=>{
 const h=setup([draft,pass]);let sent=0,opened=0;
 h.context.openBossConversation=async()=>{opened++;return{ok:true}};
 h.context.sendBossGreetingInChat=async(_job,text,review,{settings})=>{
  Object.assign(h.context,{text,review,settings});h.run('assertBossGreetingAuthorized(text,review,settings)');sent++;return{confirmed:true};
 };
 const result=await h.run('applyBossJob(job,detail)');
 assert.equal(result.ok,true);assert.equal(opened,1);assert.equal(sent,1);assert.equal(h.requests.length,2);
 assert.equal(h.context.text,draft.text+'\n'+footer);
 const input=JSON.parse(h.requests[0].messages[1].content);
 assert.equal(input.minCharacters,200-reserved);assert.equal(input.maxCharacters,300-reserved);assert.equal(input.targetCharacters,300-reserved);
 assert.equal(input.fixedClosing,footer);assert.match(h.requests[0].messages[0].content,/只撰写正文/);
 const review=JSON.parse(h.requests[1].messages[1].content);
 assert.equal(review.greeting,h.context.text);assert.equal(review.fixedClosing,footer);assert.equal(review.maxCharacters,300);
 assert.equal(h.context.review.reviewedText,h.context.text);
});
test('本地匹配预览显示完整结尾，原简历不变且无模型调用',async()=>{
 const h=setup();h.run('config.bossGreetingUseAI=false;config.greetingAIEndpoint="";config.greetingAIModel="";config.bossGreetingPreviewOnly=true');
 const before=h.run('config.candidateProfile');const result=await h.run('prepareBossGreeting(job,detail,config)');
 assert.ok(result.text.endsWith('\n'+footer));assert.ok(Array.from(result.text).length<=300);
 assert.equal(result.proofread.status,'unreviewed');assert.equal(h.requests.length,0);assert.equal(h.run('config.candidateProfile'),before);
});
test('模型重复回显固定结尾只保留一份，不增加模型调用',async()=>{
 const h=setup([{...draft,text:draft.text+'\n'+footer+'\n'+footer},pass]);
 const result=await h.run('prepareBossGreeting(job,detail,config)');
 assert.equal(result.text,draft.text+'\n'+footer);assert.equal(h.requests.length,2);
});
test('精简路径扣除结尾预算，URL不触发完整句末检查',async()=>{
 const h=setup([draft]);const result=await h.run('compressBossGreeting(job,detail,greetingFactsForJob(getGreetingFacts(config),job,detail),["E1","W3"],config)');
 assert.equal(result.text,draft.text+'\n'+footer);assert.equal(JSON.parse(h.requests[0].messages[1].content).maxCharacters,300-reserved);
});
test('事实修正只重写正文，结尾恢复后复核并绑定全文凭据',async()=>{
 const major={verdict:'repair',majorErrors:[{category:'responsibility_inflated',draftQuote:'实习期间协助',sourceQuote:'实习期间协助',reason:'隔离测试事实反馈'}],suggestions:[]};
 const revised={...draft,text:draft.text.replace('期待与您交流。','期待进一步沟通。')};
 const h=setup([draft,major,revised,pass]);const result=await h.run('prepareBossGreeting(job,detail,config)');
 assert.equal(h.requests.length,4);assert.equal(result.text,revised.text+'\n'+footer);
 assert.equal(result.proofread.reviewedText,result.text);assert.equal(result.proofread.repairRounds,1);
 const repair=JSON.parse(h.requests[2].messages[1].content);
 assert.equal(repair.previousGreeting,draft.text);assert.equal(repair.maxCharacters,300-reserved);
 assert.equal(JSON.parse(h.requests[3].messages[1].content).greeting,result.text);
});
test('加结尾超限时先修正正文，不截断链接或放宽上限',async()=>{
 const long={text:'您好，我有三年工作经验。'+facts.slice(0,3).join('').replace('，不负责独立审批','')+workflows[2].text,evidenceIds:['E1','E2','E3','W3']};
 const h=setup([long,draft,pass]);const result=await h.run('prepareBossGreeting(job,detail,config)');
 assert.equal(result.text,draft.text+'\n'+footer);assert.equal(result.proofread.repairRounds,1);
 assert.match(JSON.parse(h.requests[1].messages[1].content).feedback,/字数上限/);
 assert.ok(Array.from(result.text).length>=200&&Array.from(result.text).length<=300);
});
test('发送前拒绝缺失改动重复的结尾，以及旧正文的核验凭据',()=>{
 const h=setup();
 for(const text of [draft.text,draft.text+'\n'+footer.replace('portfolio.example','wrong.example'),draft.text+'\n'+footer+'\n'+footer]){
  Object.assign(h.context,{text,review:{status:'passed',reviewedText:text,checks:['facts']}});
  assert.throws(()=>h.run('assertBossGreetingAuthorized(text,review,config)'),/固定结尾|字数上限|最低/);
 }
 Object.assign(h.context,{text:draft.text+'\n'+footer,review:{status:'passed',reviewedText:draft.text,checks:['facts']}});
 assert.throws(()=>h.run('assertBossGreetingAuthorized(text,review,config)'),/完整校对/);
});
test('固定原文保持不变，通用版无私人链接，构建拒绝无效结尾',async()=>{
 const h=setup();h.run('config.bossGreetingMode="fixed";config.bossFixedGreeting="您好，期待沟通。";config.bossFixedGreetingConfirmed=true;config.bossFixedGreetingConfirmedText=config.bossFixedGreeting');
 const result=await h.run('prepareBossGreeting(job,detail,config)');assert.equal(result.text,'您好，期待沟通。');assert.equal(h.requests.length,0);
 const publicBuild=setup([],false);assert.equal(publicBuild.run('getGreetingFooter(config)'),'');
 const header=readFileSync(new URL('../src/userscript-header.js',import.meta.url),'utf8');
 const source=readFileSync(new URL('../src/00-config.js',import.meta.url),'utf8');
 assert.ok(!applyBuildVariant(header,source).config.includes(footer));
 for(const greetingFooter of [123,'x'.repeat(121),'text\nhttps://portfolio.example']){
  assert.throws(()=>applyBuildVariant(header,source,{...personalProfile,greetingFooter}),/私人话术结尾/);
 }
});
