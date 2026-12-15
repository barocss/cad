/** Reflective data checks happen before reading any authored field/accessor. */
export function ownRecord(value:unknown,allowed:readonly string[],required:readonly string[]=allowed,path='input'):Record<string,unknown>{
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw new Error(`${path} must be a plain data record`);
 const keys=Reflect.ownKeys(value);if(keys.length>allowed.length||keys.some(k=>typeof k!=='string'||!allowed.includes(k)))throw new Error(`${path} has missing or unsupported data fields`);
 const descriptors=Object.getOwnPropertyDescriptors(value);
 if(keys.some(k=>typeof k!=='string'||!allowed.includes(k)||!('value'in descriptors[k])||!descriptors[k].enumerable)||required.some(k=>!Object.hasOwn(descriptors,k)))throw new Error(`${path} has missing or unsupported data fields`);
 return Object.fromEntries(Object.entries(descriptors).map(([k,d])=>[k,d.value]));
}
/** Used only for compiler-owned data; authored records must pass their guards first. */
export function copyGpuData<T>(value:T):T{if(Array.isArray(value))return value.map(v=>copyGpuData(v))as T;if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,copyGpuData(v)]))as T;return value;}
export function freezeGpuData<T>(value:T):T{if(value&&typeof value==='object'){for(const child of Object.values(value))freezeGpuData(child);Object.freeze(value);}return value;}
