import Link from 'next/link';
export default function NotFound() { return <div className="py-16"><h1 className="text-2xl font-semibold">Page not found</h1><Link href="/" className="mt-5 inline-block text-primary underline">Back to overview</Link></div>; }
