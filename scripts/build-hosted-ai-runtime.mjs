import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
// Only the CLI bridge and structural rules, not a second copy of Bookmaker.
export const runtimeFiles=[
  'book-ai-repair.mjs','BOOK_FORMAT.md','MD_TO_WEB_POLICY.md',
  'scripts/bookmaker-ai-service.mjs','scripts/bookmaker-ai-cli.ps1','scripts/setup-bookmaker-ai.ps1','scripts/run-ai-structure.ps1','scripts/ai-structure-v2.mjs',
  'ai-preprocess/STRUCTURE-REVIEW-V2.md','ai-preprocess/STRUCTURE-PLAN-SCHEMA.json','ai-preprocess/BOOK-REPAIR-SCHEMA.json'
];
export async function buildHostedRuntime(output){
  await fs.mkdir(output,{recursive:true});const files=[];
  for(const name of runtimeFiles){const bytes=await fs.readFile(path.join(root,name)),target=path.join(output,'files',name);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes);files.push({path:name,sha256:sha(bytes)});}
  const version=sha(JSON.stringify(files)).slice(0,16);
  await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify({format:'ttrpgir-ai-runtime-v1',version,files},null,2)+'\n');
  await fs.copyFile(path.join(root,'scripts','install-hosted-ai.ps1'),path.join(output,'install.ps1'));
  return version;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const output=path.resolve(process.argv[2]||path.join(root,'dist','ai-runtime'));console.log(`Hosted AI runtime ${await buildHostedRuntime(output)}: ${output}`);
}
