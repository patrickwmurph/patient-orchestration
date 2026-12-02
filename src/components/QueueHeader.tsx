import Link from 'next/link';

export function QueueHeader({ title, help }: { title: string; help?: string }) {
  return (
    <>
      <div className="small"><Link href="/queues">← All workqueues</Link></div>
      <h1>{title} {help && <span className="small" title={help}>ⓘ</span>}</h1>
    </>
  );
}
