import {readFile,readdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const manifest=JSON.parse(await readFile(new URL('./skill-packages/manifest.json',import.meta.url),'utf8'));
const hash=b=>createHash('sha1').update(Buffer.concat([Buffer.from('blob '+b.length+'\0'),b])).digest('hex');
let errors=[];let normalized=0;
for(const f of manifest.files){try{const url=new URL(f.dest,import.meta.url);let buffer=await readFile(url);if(hash(buffer)!==f.sha){const candidates=[Buffer.from(buffer.toString().replaceAll('\r\n','\n')),buffer.subarray(0,buffer.length-1),Buffer.from(buffer.toString().trimEnd()+'\n'),Buffer.from(buffer.toString().trimEnd())];const match=candidates.find(b=>hash(b)===f.sha);if(match){await writeFile(url,match);normalized++;}else errors.push('Content differs from upstream: '+f.dest);}}catch(e){errors.push(f.dest+': '+e.message);}}
const dirs=await readdir(new URL('./skill-packages/',import.meta.url),{withFileTypes:true});let skills=0;
for(const d of dirs.filter(d=>d.isDirectory())){const text=await readFile(new URL('./skill-packages/'+d.name+'/SKILL.md',import.meta.url),'utf8');if(!/^---\r?\n/.test(text)||!/^name:\s*.+$/m.test(text)||!/^description:\s*.+$/m.test(text))errors.push('Invalid frontmatter: '+d.name);skills++;}
console.log(JSON.stringify({files:manifest.files.length,skills,normalized,errors},null,2));if(errors.length||skills!==28)process.exitCode=1;
