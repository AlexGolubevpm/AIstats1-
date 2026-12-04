import Link from "next/link";

// Shown to everyone, signed in or not: it says nothing about what the site hosts.
export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-bg p-6">
      <div className="card max-w-sm p-8 text-center">
        <div className="text-4xl font-semibold text-faint">404</div>
        <h1 className="mt-2 text-lg font-semibold">Page not found</h1>
        <Link href="/" className="mt-4 inline-block text-sm text-accent hover:underline">Home →</Link>
      </div>
    </main>
  );
}
