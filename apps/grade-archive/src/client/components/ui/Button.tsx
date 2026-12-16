import {useEffect,useState,type ButtonHTMLAttributes} from 'react';
import {Check} from 'lucide-react';
import './button.css';
type Props=ButtonHTMLAttributes<HTMLButtonElement> & {variant?:'primary'|'secondary'};
export function Button({variant='secondary',className='',type='button',...props}:Props){return <button type={type} className={`${variant}-button ${className}`} {...props}/>;}
export function UpdateButton({busy=false,success=0,children,disabled,...props}:Props & {busy?:boolean;success?:number}){
 const [done,setDone]=useState(false);
 useEffect(()=>{if(!success)return;setDone(true);const timer=setTimeout(()=>setDone(false),1600);return()=>clearTimeout(timer);},[success]);
 return <Button {...props} disabled={disabled||busy||done} aria-busy={busy} className={`update-button ${done?'is-saved':''}`}><span className="button-label" style={{opacity:done?0:1}}>{busy?'正在处理':children}</span>{done&&<Check className="button-check" size={18} aria-hidden="true"/>}</Button>;
}
export function SelectionButton({selected,children,...props}:Props & {selected:boolean}){return <Button {...props} aria-pressed={selected}>{children}</Button>;}
