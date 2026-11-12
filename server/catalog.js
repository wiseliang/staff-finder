export const defaultModules = [
 {id:'employees',name:'员工',fields:[{key:'name',label:'姓名',required:true},{key:'employeeNo',label:'工号',required:false},{key:'department',label:'部门',required:false},{key:'title',label:'职位',required:false},{key:'phone',label:'联系电话',required:false}]},
 {id:'students',name:'学生',fields:[{key:'name',label:'姓名',required:true},{key:'employeeNo',label:'学号',required:false},{key:'department',label:'班级',required:false},{key:'grade',label:'年级',required:false},{key:'school',label:'学校',required:false},{key:'major',label:'专业',required:false},{key:'classNo',label:'班号',required:false}]},
];
export function validateFields(fields){
 if(!Array.isArray(fields)||fields.length<1||fields.length>20)throw new Error('每个模块需要1～20个录入字段');
 const keys=new Set();
 const result=fields.map(f=>{
  if(!f||typeof f.label!=='string'||!/[\S]/.test(f.label||'')||f.label.length>30||!/^[a-zA-Z][a-zA-Z0-9_]{0,29}$/.test(f.key||'')||['__proto__','constructor','prototype','libraryId','consent','photos','id','status','details'].includes(f.key)||keys.has(f.key))throw new Error('字段名称或标识不正确，且不能重复');
  keys.add(f.key);return {key:f.key,label:f.label.trim(),required:f.key==='name'||!!f.required};
 });
 if(!keys.has('name'))throw new Error('必须保留姓名字段');return result;
}
