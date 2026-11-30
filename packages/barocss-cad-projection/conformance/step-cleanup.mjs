// Pure cleanup decision used by the source owner. No native or file-system dependency.
export function finishStepCleanup(state,cleanup){
 try{cleanup();}catch(reason){
  if(state.value){state.value.cleanupReasonPresent=true;state.value.cleanupReason=reason;state.value.nativePassed=false;}
  else if(state.primaryPresent)throw new AggregateError([state.primary,reason],'STEP source failed and temporary cleanup also failed.',{cause:state.primary});
  else throw reason;
 }
}
