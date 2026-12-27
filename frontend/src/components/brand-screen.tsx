import { BrandMark } from "@/components/brand-mark";

/** Full-screen loader. Without text it matches the one in index.html, so app start looks like one screen. */
export function BrandScreen({ id, text }: { id?: string; text?: string }) {
  return (
    <main className="brand-screen">
      <BrandMark loading="stock" className="brand-anchor" />
      <p id={id} role="status">
        {text ?? <span className="sr-only">Loading Panindo</span>}
      </p>
    </main>
  );
}
