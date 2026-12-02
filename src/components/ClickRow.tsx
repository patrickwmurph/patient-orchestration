'use client';
import { useRouter } from 'next/navigation';

/** Makes a whole table row navigate; the link inside stays the keyboard and new-tab target. */
export function ClickRow({ href, children, ...rest }: { href: string; children: React.ReactNode } & React.HTMLAttributes<HTMLTableRowElement>) {
  const router = useRouter();
  return (
    <tr {...rest} className="clickrow" onClick={(e) => { if (!(e.target as HTMLElement).closest('a,button')) router.push(href); }}>
      {children}
    </tr>
  );
}
