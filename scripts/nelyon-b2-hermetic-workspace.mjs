import {execFileSync} from 'node:child_process';
import {Buffer} from 'node:buffer';
import {devNull} from 'node:os';
import {types} from 'node:util';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync,readdirSync,mkdirSync,mkdtempSync,realpathSync,readlinkSync,openSync,closeSync,fstatSync,readSync,constants} from 'node:fs';
import {join,dirname,isAbsolute,resolve} from 'node:path';

const states=new WeakMap();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw new Error('B2_HERMETIC_WORKSPACE_INVALID');};
const digest=/^[a-f0-9]{64}$/;
const supabaseRootCaSha256='700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7';
const supabaseRootCaBase64='LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUR4RENDQXF5Z0F3SUJBZ0lVYkx4TW9kNjJQMmt0Q2lBa3huS0p3dEU5VlBZd0RRWUpLb1pJaHZjTkFRRUwKQlFBd2F6RUxNQWtHQTFVRUJoTUNWVk14RURBT0JnTlZCQWdNQjBSbGJIZGhjbVV4RXpBUkJnTlZCQWNNQ2s1bApkeUJEWVhOMGJHVXhGVEFUQmdOVkJBb01ERk4xY0dGaVlYTmxJRWx1WXpFZU1Cd0dBMVVFQXd3VlUzVndZV0poCmMyVWdVbTl2ZENBeU1ESXhJRU5CTUI0WERUSXhNRFF5T0RFd05UWTFNMW9YRFRNeE1EUXlOakV3TlRZMU0xb3cKYXpFTE1Ba0dBMVVFQmhNQ1ZWTXhFREFPQmdOVkJBZ01CMFJsYkhkaGNtVXhFekFSQmdOVkJBY01DazVsZHlCRApZWE4wYkdVeEZUQVRCZ05WQkFvTURGTjFjR0ZpWVhObElFbHVZekVlTUJ3R0ExVUVBd3dWVTNWd1lXSmhjMlVnClVtOXZkQ0F5TURJeElFTkJNSUlCSWpBTkJna3Foa2lHOXcwQkFRRUZBQU9DQVE4QU1JSUJDZ0tDQVFFQXFRWFcKUXlIT0IrcVIyR0pvYkNxL0NCbVE0MEcwb0RtQ0MzbXpWbm44c3Y0WE5lV3RFNVhjRUwwdVZpaDdKbzREa3gxUQpEbUdIQkgxekRmZ3MycVhpTGI2eHB3L0NLUVB5cFpXMUpzc09UTUlmUXBwTlE4N0s3NVlhMHAyNVkzZVBTMnQyCkd0dkh4TmpVVjZrak9aakVuMnlXRWNCZHBPVkNVWUJWRkJOTUI0WUJIa05SRGEvK1M0dXl3QW9hVFduQ0pMVWkKY3ZUbEhtTXc2eFNRUW4xVWZSUUhrNTBETUNFSjdDeTFSeHJaSnJrWFhSUDNMcVFMMmlqSjZGNHlNZmgrR3liNApPNFhham9Wai8rUjRHd3l3S1lyclM4UHJTTnR3eHI1U3RsUU84eklRVVNNaXEyNndNOG1nRUxGbFMvMzJVY2x0Ck5hUTF4QlJpemt6cFpjdDlEd0lEQVFBQm8yQXdYakFMQmdOVkhROEVCQU1DQVFZd0hRWURWUjBPQkJZRUZLalgKdVhZMzJDenRraEltbmc0eUpOVXRhVVlzTUI4R0ExVWRJd1FZTUJhQUZLalh1WFkzMkN6dGtoSW1uZzR5Sk5VdAphVVlzTUE4R0ExVWRFd0VCL3dRRk1BTUJBZjh3RFFZSktvWklodmNOQVFFTEJRQURnZ0VCQUI4c3B6Tm4rNFZVCnRWeGJkTWFYKzM5WjUwc2M3dUFUbXVzMTZqbW1IamhJSHorbC85R2xKNUtxQU1PeDI2bVBaZ2Z6RzdvbmVMMmIKVlcrV2dZVWtUVDNYRVBGV25UcDJSSndRYW84L3RZUFhXRUpEYzBXVlFIcnBtbldPRktVL2QzTXFCZ0JtNXkrNgpqQjgxVFUvUkcyclZlclBEV1ArMU1NY05OeTA0OTFDVEw1WFFaN0pmREpKOUNDbVhTZHRUbDR1VVFuU3V2L1F4CkNlYTEzQlgyWmdKYzdBdTMwdmloTGh1YjUyRGU0UC80Z29uS3NOSFlkYldqZzdPV0t3TnYveml0R0RWREI5WTIKQ01UeVpLRzNYRXU1R2hsMUxFbkkzUW1FS3NxYUNMdjEyQm5WamJrU2Vac01uZXZKUHMxWWU2VGpqSndkaWs1UApvL2JLaUl6K0ZxOD0KLS0tLS1FTkQgQ0VSVElGSUNBVEUtLS0tLQo=';
function pinnedSupabaseRootCa(){
 const bytes=Buffer.from(supabaseRootCaBase64,'base64');
 if(bytes.length!==1367||hash(bytes)!==supabaseRootCaSha256)fail();
 let certificate;try{certificate=new X509Certificate(bytes);}catch{fail();}
 if(certificate.ca!==true||certificate.subject!==certificate.issuer
  ||certificate.checkIssued(certificate)!==true||certificate.verify(certificate.publicKey)!==true)fail();
 return bytes;
}
function regularBytes(path){
 const stat=lstatSync(path);if(!stat.isFile() || stat.isSymbolicLink() || stat.nlink!==1)fail();
 return readFileSync(path);
}
const metadataPath='home/.supabase/telemetry.json';
function checkedMetadata(path,state){
 let fd;
 try{
  const before=lstatSync(path);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>512)fail();
  fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));const opened=fstatSync(fd);
  if(!opened.isFile()||opened.nlink!==1||opened.size>512||opened.ino!==before.ino||opened.dev!==before.dev)fail();
  const buffer=Buffer.alloc(513),length=readSync(fd,buffer,0,513,0);if(length>512||length!==opened.size)fail();
  const after=lstatSync(path);if(!after.isFile()||after.isSymbolicLink()||after.nlink!==1||after.ino!==opened.ino||after.dev!==opened.dev||after.size!==length)fail();
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,length));const value=JSON.parse(text);
  if(!value||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype||JSON.stringify(value)!==text
   ||Object.keys(value).sort().join(',')!=='device_id,enabled,schema_version,session_id,session_last_active'
   ||value.enabled!==false||value.schema_version!==1||value.device_id!==state.metadata.device_id||value.session_id!==state.metadata.session_id
   ||typeof value.session_last_active!=='string')fail();
  const at=Date.parse(value.session_last_active);
  if(!Number.isFinite(at)||new Date(at).toISOString()!==value.session_last_active||at<state.metadataCreatedAt||at>Date.now())fail();
  return true;
 }finally{if(fd!==undefined)closeSync(fd);}
}
function checkedConfig(bytes){
 // Deliberately accepts only this repository's functions-only config domain.
 // All database settings are CLI defaults; any override requires explicit review.
 const sections=new Set();let inSection=false,seenKey=false;
 for(const line of bytes.toString('utf8').split(/\r?\n/)){
  const text=line.trim();if(!text || text.startsWith('#'))continue;
  const section=text.match(/^\[functions\.([A-Za-z0-9_-]+)\]$/);
  if(section){if(sections.has(section[1]))fail();sections.add(section[1]);inSection=true;seenKey=false;continue;}
  if(!inSection || seenKey || !/^verify_jwt\s*=\s*(true|false)$/.test(text))fail();
  seenKey=true;
 }
}
export function createHermeticMigrationWorkspace({parent,binaryPath,binarySha256,files}){
 try{
  if(!isAbsolute(parent)||!isAbsolute(binaryPath)||!digest.test(binarySha256)||!Array.isArray(files))fail();
  const parentReal=realpathSync(parent);if(!lstatSync(parentReal).isDirectory())fail();
  const binary=regularBytes(binaryPath);if(hash(binary)!==binarySha256)fail();
  const checked=[];const names=new Set();
  for(const item of files){
   if(!item || typeof item.path!=='string' || !(item.path==='supabase/config.toml' || /^supabase\/migrations\/20[0-9]{12}_[A-Za-z0-9][A-Za-z0-9_-]*\.sql$/.test(item.path))
    ||names.has(item.path)||!Buffer.isBuffer(item.bytes)||!digest.test(item.sha256)||hash(item.bytes)!==item.sha256)fail();
   names.add(item.path);checked.push({path:item.path,bytes:Buffer.from(item.bytes),sha256:item.sha256});
  }
  if(!names.has('supabase/config.toml'))fail();
  checkedConfig(checked.find(f=>f.path==='supabase/config.toml').bytes);
  const cwd=mkdtempSync(join(parentReal,'b2-hermetic-'));
  mkdirSync(join(cwd,'supabase','migrations'),{recursive:true});
  mkdirSync(join(cwd,'tool'));
  mkdirSync(join(cwd,'home'),{mode:0o700});
  mkdirSync(join(cwd,'home','.supabase'),{mode:0o700});
  const rootCertificatePath=join(cwd,'home','supabase-root-ca.crt');
  writeFileSync(rootCertificatePath,pinnedSupabaseRootCa(),{flag:'wx',mode:0o400});
  const metadataCreatedAt=Date.now();
  const metadata={enabled:false,device_id:randomUUID(),session_id:randomUUID(),session_last_active:new Date(metadataCreatedAt).toISOString(),schema_version:1};
  writeFileSync(join(cwd,metadataPath),JSON.stringify(metadata),{flag:'wx',mode:0o600});
  const executable=join(cwd,'tool',process.platform==='win32'?'supabase.exe':'supabase');
  writeFileSync(executable,binary,{flag:'wx',mode:0o500});
  for(const item of checked){const path=join(cwd,item.path);writeFileSync(path,item.bytes,{flag:'wx',mode:0o400});}
  const result=Object.freeze({cwd,binaryPath:executable,binarySha256,homePath:join(cwd,'home'),rootCertificatePath});
  const expected=new Map(checked.map(f=>[f.path,f.sha256]));expected.set(`tool/${process.platform==='win32'?'supabase.exe':'supabase'}`,binarySha256);
  expected.set('home/supabase-root-ca.crt',supabaseRootCaSha256);
  states.set(result,{cwd,expected,metadata,metadataCreatedAt});verifyHermeticMigrationWorkspace(result);return result;
 }catch{fail();}
}
export function verifyHermeticMigrationWorkspace(workspace){
 try{
  const state=states.get(workspace);if(!state || realpathSync(state.cwd)!==state.cwd)fail();
  for(const directory of ['supabase','supabase/migrations','tool','home','home/.supabase']){
    const stat=lstatSync(join(state.cwd,directory));if(!stat.isDirectory()||stat.isSymbolicLink())fail();
  }
  const actual=new Map();
  const walk=(root,prefix='')=>{
   for(const name of readdirSync(root)){
    const relative=prefix+name;const path=join(root,name);const stat=lstatSync(path);
    if(stat.isSymbolicLink())fail();
    if(stat.isDirectory()){
     if(!['supabase','supabase/migrations','tool','home','home/.supabase'].includes(relative))fail();walk(path,relative+'/');
    }else if(stat.isFile()){if(relative===metadataPath){checkedMetadata(path,state);actual.set(relative,'metadata');}else actual.set(relative,hash(regularBytes(path)));}else fail();
   }
  };
  walk(state.cwd);
  if(actual.size!==state.expected.size+1||actual.get(metadataPath)!=='metadata')fail();
  for(const [path,digest] of state.expected)if(actual.get(path)!==digest)fail();
  return true;
 }catch{fail();}
}

export function verifyHermeticMigrationManifest(workspace,manifest) {
  verifyHermeticMigrationWorkspace(workspace);
  const state=states.get(workspace),migrations=manifest?.resources?.migrations;
  if(!Array.isArray(migrations))fail();
  const versions=new Set();
  for(const item of migrations){
    const match=typeof item?.path==='string'&&item.path.match(/^supabase\/migrations\/(20[0-9]{12})_[A-Za-z0-9][A-Za-z0-9_-]*\.sql$/);
    if(!match||item.version!==match[1]||versions.has(item.version)||!digest.test(item.sha256)
      ||state.expected.get(item.path)!==item.sha256)fail();
    versions.add(item.version);
  }
  return true;
}


const PROJECTION_SIZE=6;

function requireProjectionFields(value,keys) {
  if (!value || types.isProxy(value) || Object.getPrototypeOf(value)!==Object.prototype
    || Reflect.ownKeys(value).length!==keys.length) fail();
  for (const key of keys) {
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor,'value')) fail();
  }
}

// Validate every Git entry, including excluded bytes, before selecting a prefix.
// Only the reviewed six-migration suffix can be shortened, never its history.
function projectMigrationFiles(files,projection) {
  if (projection===undefined) return files;
  requireProjectionFields(projection,['migrations','targetVersion']);
  const {migrations,targetVersion}=projection;
  if (types.isProxy(migrations) || !Array.isArray(migrations) || Object.getPrototypeOf(migrations)!==Array.prototype
    || migrations.length!==PROJECTION_SIZE || Reflect.ownKeys(migrations).length!==PROJECTION_SIZE+1) fail();
  const inventory=files.filter(file=>file.path!=='supabase/config.toml');
  const versions=inventory.map(file=>file.path.match(/^supabase\/migrations\/(20[0-9]{12})_/)[1]);
  if (versions.some((version,index)=>index>0 && version<=versions[index-1])) fail();
  const offset=inventory.length-migrations.length;
  if (offset<0) fail();
  let target=-1;
  for (let index=0;index<migrations.length;index++) {
    const row=Object.getOwnPropertyDescriptor(migrations,index)?.value;
    requireProjectionFields(row,['path','version','sha256']);
    const file=inventory[offset+index];
    if (row.path!==file.path || row.version!==versions[offset+index] || row.sha256!==file.sha256) fail();
    if (row.version===targetVersion) target=index;
  }
  if (target<0) fail();
  const excluded=new Set(inventory.slice(offset+target+1).map(file=>file.path));
  return files.filter(file=>!excluded.has(file.path));
}

// Authenticate the COMPLETE config+migration inventory against a concrete local
// Git commit. No caller-supplied success flag, replacement objects or lazy fetch.
export function verifyHermeticGitSource(workspace,{repositoryRoot,approvedSha,projection}) {
 try{
  verifyHermeticMigrationWorkspace(workspace);
  if(!isAbsolute(repositoryRoot)||typeof approvedSha!=='string'||!/^[a-f0-9]{40}$/.test(approvedSha))fail();
  const environment={GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':devNull,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1'};
  for(const key of ['PATH','Path','SystemRoot','SYSTEMROOT'])if(typeof process.env[key]==='string')environment[key]=process.env[key];
  const git=args=>execFileSync('git',['--no-replace-objects','--literal-pathspecs','-c','core.fsmonitor=false',...args],{
    cwd:repositoryRoot,env:environment,shell:false,windowsHide:true,timeout:15000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
  if(git(['rev-parse','--verify',`${approvedSha}^{commit}`]).toString('utf8').trim()!==approvedSha)fail();
  const entries=git(['ls-tree','-r','-z','--full-tree',approvedSha,'--','supabase/config.toml','supabase/migrations']).toString('utf8').split('\0').filter(Boolean);
  const expected=states.get(workspace).expected;const sourceFiles=new Map();
  const wanted=[...expected.keys()].filter(path=>path.startsWith('supabase/'));
  if(entries.length<wanted.length || entries.length-wanted.length>=PROJECTION_SIZE)fail();
  for(const entry of entries){
    const match=entry.match(/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/);
    if(!match||sourceFiles.has(match[3]))fail();
    const path=match[3];
    const present=expected.has(path);
    if(!present && (projection===undefined || path==='supabase/config.toml'))fail();
    if(path!=='supabase/config.toml' && !/^supabase\/migrations\/20[0-9]{12}_[A-Za-z0-9][A-Za-z0-9_-]*\.sql$/.test(path))fail();
    const bytes=present ? regularBytes(join(workspace.cwd,path)) : git(['cat-file','blob',match[2]]);
    const oid=createHash('sha1').update(Buffer.from(`blob ${bytes.length}\0`)).update(bytes).digest('hex');
    if(oid!==match[2])fail();sourceFiles.set(path,{path,sha256:hash(bytes)});
  }
  const projected=projectMigrationFiles([...sourceFiles.values()],projection);
  if(projected.length!==wanted.length||projected.some(file=>expected.get(file.path)!==file.sha256))fail();
  verifyHermeticMigrationWorkspace(workspace);return true;
 }catch{fail();}
}




export function readApprovedMigrationFiles({repositoryRoot,approvedSha,projection}) {
 try {
  if(!isAbsolute(repositoryRoot)||typeof approvedSha!=='string'||!/^[a-f0-9]{40}$/.test(approvedSha))fail();
  const env={GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':devNull,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1'};
  for(const key of ['PATH','Path','SystemRoot','SYSTEMROOT'])if(typeof process.env[key]==='string')env[key]=process.env[key];
  const git=args=>execFileSync('git',['--no-replace-objects','--literal-pathspecs','-c','core.fsmonitor=false',...args],{cwd:repositoryRoot,env,shell:false,windowsHide:true,timeout:15000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
  if(git(['rev-parse','--verify',`${approvedSha}^{commit}`]).toString('utf8').trim()!==approvedSha)fail();
  const entries=git(['ls-tree','-r','-z','--full-tree',approvedSha,'--','supabase/config.toml','supabase/migrations']).toString('utf8').split('\0').filter(Boolean);
  const files=[],paths=new Set();
  for(const entry of entries){
   const match=entry.match(/^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/);
   if(!match)fail();const path=match[3];
   if(paths.has(path)||!(path==='supabase/config.toml'||/^supabase\/migrations\/20[0-9]{12}_[A-Za-z0-9][A-Za-z0-9_-]*\.sql$/.test(path)))fail();
   const bytes=git(['cat-file','blob',match[2]]);
   if(createHash('sha1').update(Buffer.from(`blob ${bytes.length}\0`)).update(bytes).digest('hex')!==match[2])fail();
   paths.add(path);files.push({path,bytes,sha256:hash(bytes)});
  }
  if(!paths.has('supabase/config.toml'))fail();checkedConfig(files.find(f=>f.path==='supabase/config.toml').bytes);
  return projectMigrationFiles(files,projection);
 }catch{fail();}
}

// setup-cli's npm .bin entry is a locator only. Never execute/copy its JS shim.
export function resolveInstalledLinuxCliBinary({shimPath,binarySha256}){
 try{
  if(typeof shimPath!=='string'||!isAbsolute(shimPath)||!digest.test(binarySha256))fail();
  const shim=resolve(shimPath),npmRoot=dirname(dirname(shim));
  if(shim!==join(npmRoot,'.bin','supabase')||realpathSync(npmRoot)!==npmRoot)fail();
  for(const part of ['.bin','supabase','supabase/dist','@supabase','@supabase/cli-linux-x64','@supabase/cli-linux-x64/bin']){
   const p=join(npmRoot,part),stat=lstatSync(p);if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(p)!==p)fail();
  }
  if(!lstatSync(shim).isSymbolicLink()||resolve(dirname(shim),readlinkSync(shim))!==join(npmRoot,'supabase','dist','supabase.js'))fail();
  const shimTarget=join(npmRoot,'supabase','dist','supabase.js');if(lstatSync(shimTarget).size>1024*1024)fail();regularBytes(shimTarget);
  for(const [relative,name]of [['supabase','supabase'],['@supabase/cli-linux-x64','@supabase/cli-linux-x64']]){
   const p=join(npmRoot,relative,'package.json');if(lstatSync(p).size>65536)fail();const pkg=JSON.parse(regularBytes(p).toString('utf8'));
   if(pkg.name!==name||pkg.version!=='2.120.0')fail();
  }
  const binary=join(npmRoot,'@supabase','cli-linux-x64','bin','supabase');const bytes=regularBytes(binary);
  if(bytes.length<64||hash(bytes)!==binarySha256||!bytes.subarray(0,7).equals(Buffer.from([127,69,76,70,2,1,1]))
   ||![2,3].includes(bytes.readUInt16LE(16))||bytes.readUInt16LE(18)!==62)fail();
  if(realpathSync(binary)!==binary)fail();return binary;
 }catch{fail();}
}
