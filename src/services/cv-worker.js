import {parentPort,workerData} from 'node:worker_threads';
import {unzipSync,strFromU8} from 'fflate';
import {load} from 'cheerio';

async function extract(data){
  if(data[0]===80&&data[1]===75){
    const files=unzipSync(data,{filter:f=>f.name==='word/document.xml'&&f.originalSize<=3000000});
    const xml=strFromU8(files['word/document.xml']);
    const doc=load(xml,{xml:true});
    return doc('w\\:p').toArray().map(p=>doc(p).text()).join('\n');
  }
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf=await getDocument({data,useSystemFonts:false,disableFontFace:true,isEvalSupported:false}).promise;
  if(pdf.numPages>10) throw Error('Too many pages');
  const lines=[];
  for(let i=1;i<=pdf.numPages;i++){
    const content=await (await pdf.getPage(i)).getTextContent();
    lines.push(content.items.map(t=>t.str+(t.hasEOL?'\n':' ')).join(''));
  }
  return lines.join('\n');
}
extract(workerData).then(text=>parentPort.postMessage(text.trim().slice(0,6000))).catch(()=>parentPort.postMessage(''));
