export function sessionInProject(cwd:string,project:string,windows:boolean){
  const normalize=(value:string)=>{const normalized=value.replaceAll('\\','/').replace(/\/$/,'');return windows?normalized.toLowerCase():normalized;};
  const directory=normalize(cwd),root=normalize(project);return directory===root||directory.startsWith(root+'/');
}
