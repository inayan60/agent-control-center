import { TranscriptReader } from '@/components/history';
export default async function Page({params}:{params:Promise<{id:string}>}){const {id}=await params;return <TranscriptReader id={id} />;}
