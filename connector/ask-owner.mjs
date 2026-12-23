/** A window on the owner's screen: may this program connect? The answer comes from their own hand. No password is needed, and none exists. */
import {spawn} from 'node:child_process';
const SCRIPT=`on run argv
  tell me to activate
  try
    set r to display dialog (item 1 of argv) with title "Navish Commander" buttons {"Don't allow", "Allow"} default button "Don't allow" cancel button "Don't allow" with icon caution giving up after 60
    if gave up of r then return "unanswered"
    return "allowed"
  on error number -128
    return "denied"
  end try
end run`;
export const question=({client,code,near})=>`${client} wants to connect to Commander. It could then run commands, read files and use apps on this Mac.\n\nAllow it only if you are connecting an account right now and your browser shows this code:\n\n${String(code).split('').join(' ')}\n\n${{yes:'The request comes from your own network.',no:'The request comes from another network than the one of this Mac.'}[near]??''}`.trim();
export function askOwner(q,{command='/usr/bin/osascript',ms=70000}={}){
  return new Promise(ok=>{
    const c=spawn(command,['-e',SCRIPT,'--',question(q)],{stdio:['ignore','pipe','ignore']});let out='';const t=setTimeout(()=>c.kill(),ms);c.stdout.on('data',d=>{out+=d;});
    c.on('error',()=>{clearTimeout(t);ok('unanswered');});c.on('close',()=>{clearTimeout(t);const a=out.trim();ok(a==='allowed'||a==='denied'?a:'unanswered');});
  });
}
