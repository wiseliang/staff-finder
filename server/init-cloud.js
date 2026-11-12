import { cloudProvider } from './cloud.js';
const p=cloudProvider(process.env);
await p.call('CreateGroup',{GroupId:p.group,GroupName:'识同事内部人员库',FaceModelVersion:'3.0'});
console.log('人员库已创建。请勿将此人员库与其他应用共用。');
