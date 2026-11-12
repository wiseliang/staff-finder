import Papa from 'papaparse';
export async function readTable(file){
 if(!file||file.size>5*1024*1024)throw new Error('请选择5MB以内的 Excel (.xlsx) 或 CSV 名册');
 let rows;
 if(file.name.toLowerCase().endsWith('.csv')){const parsed=Papa.parse(await file.text(),{skipEmptyLines:'greedy'});if(parsed.errors.length)throw new Error('CSV格式无法读取，请使用模板重新保存');rows=parsed.data;}
 else if(file.name.toLowerCase().endsWith('.xlsx')){const {default:ExcelJS}=await import('exceljs');const book=new ExcelJS.Workbook();await book.xlsx.load(await file.arrayBuffer());const sheet=book.worksheets[0];if(!sheet)throw new Error('Excel没有工作表');rows=[];sheet.eachRow({includeEmpty:false},r=>{const values=[];for(let i=1;i<=sheet.columnCount;i++)values.push(r.getCell(i).text);rows.push(values);});}
 else throw new Error('目前支持 .xlsx 和 .csv，请先将 .xls 另存为 .xlsx');
 if(rows.length<2)throw new Error('名册只有表头，没有人员记录');if(rows.length>1001)throw new Error('每次最多导入1000人，请分批导入');
 const headers=rows[0].map(x=>String(x??'').replace(/^\uFEFF/,'').trim());
 if(new Set(headers.filter(Boolean)).size!==headers.filter(Boolean).length)throw new Error('名册存在重复列名');
 return {headers,rows:rows.slice(1).filter(r=>r.some(x=>String(x??'').trim()))};
}
export function planImport(table,files,fields,existing=[]){
 if(!table)return [];
 const byName=new Map(),byPath=new Map();
 for(const f of files){if(!['image/jpeg','image/png','image/webp'].includes(f.type))continue;const key=f.name.toLowerCase();byName.set(key,[...(byName.get(key)||[]),f]);if(f.webkitRelativePath)byPath.set(f.webkitRelativePath.toLowerCase(),f);}
 const seen=new Set(),usedFiles=new Set(),codes=new Set(existing.map(p=>p.employeeNo).filter(Boolean));
 return table.rows.map((cells,i)=>{
  const values={},errors=[];
  for(const f of fields){const index=table.headers.findIndex(h=>h===f.label||h===f.key);values[f.key]=index>=0?String(cells[index]??'').trim():'';if(f.required&&!values[f.key])errors.push('缺少'+f.label);if(values[f.key].length>200)errors.push(f.label+'超过200字');}
  const code=values.employeeNo;if(code){if(codes.has(code)||seen.has(code))errors.push('编号重复或已存在');seen.add(code);}
  const photoCol=table.headers.findIndex(h=>['照片','照片文件名','photos'].includes(h));const explicit=photoCol>=0?String(cells[photoCol]??'').trim():'';let matched=[];
  if(explicit){for(const name of explicit.split(/[;；|]/).map(s=>s.trim()).filter(Boolean)){const normalized=name.replaceAll('\\','/').toLowerCase(),path=byPath.get(normalized),matches=path?[path]:byName.get(normalized)||byName.get(normalized.split('/').at(-1))||[];if(matches.length!==1)errors.push('找不到唯一照片：'+name);else matched.push(matches[0]);}}
  else{const stem=(code||values.name||'').toLowerCase();for(const f of files){const base=f.name.replace(/\.[^.]*$/,'').toLowerCase();if(stem&&(base===stem||base===stem+'_1'||base===stem+'_2'||base===stem+'_3')&&['image/jpeg','image/png','image/webp'].includes(f.type))matched.push(f);}}
  matched=[...new Set(matched)];if(!matched.length)errors.push('未匹配到照片');if(matched.length>3)errors.push('照片超过3张，请在照片列指定文件');
  for(const f of matched){if(f.size>20*1024*1024)errors.push('原图超过20MB：'+f.name);if(usedFiles.has(f))errors.push('照片被多条记录重复使用：'+f.name);usedFiles.add(f);}
  return {row:i+2,values,photoNames:explicit?explicit.split(/[;；|]/).map(s=>s.trim()).filter(Boolean):matched.map(f=>f.webkitRelativePath||f.name),files:matched,errors,status:errors.length?'invalid':'ready',message:errors.join('；')};
 });
}
export async function templateBlob(fields){
 const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook(),sheet=book.addWorksheet('人员名册');
 sheet.addRow([...fields.map(f=>f.label),'照片文件名']);sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];sheet.columns.forEach(c=>{c.width=22;c.numFmt='@';});
 const help=book.addWorksheet('填写说明');for(const text of ['第一张表首行为表头，从第二行填写人员。','必填项：'+fields.filter(f=>f.required).map(f=>f.label).join('、')+'；每人至少一张照片。','编号、电话等列请设为文本，保留开头的0。','照片文件名可写 A001.jpg；多张用分号分隔，例如 A001_1.jpg;A001_2.jpg。','照片列留空时，按编号或姓名匹配同名照片，或 _1、_2、_3 后缀。','选择名册和照片文件夹后，先检查预览，再一键导入。'])help.addRow([text]);help.getColumn(1).width=100;
 return new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
export function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
