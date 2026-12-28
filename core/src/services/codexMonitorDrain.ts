/** Prevent duplicate ticks and wait for an in-flight continuation before closing its database. */
export function createTrackedResumeTick(tick:()=>Promise<void>) {
 let active:Promise<void>|null=null;
 return {
  run():Promise<void> {
   if(active)return active;
   const promise=tick();active=promise;
   void promise.then(()=>{if(active===promise)active=null;},()=>{if(active===promise)active=null;});
   return promise;
  },
  async drain():Promise<void>{if(active)await active;},
 };
}
