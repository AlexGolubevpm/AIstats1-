// xhubtraffic.com: the public landing (a placeholder until the real one). It says nothing about the analytics,
// which lives behind /login/admin; the copyright form is linked from here and from every site of the network.
import Link from "next/link";

export const metadata = { title: "XHub Traffic", description: "XHub Traffic network" };

export default function Landing() {
  return (
    <main className="grid min-h-screen place-items-center bg-bg px-4">
      <div className="max-w-md text-center">
        <h1 className="text-3xl font-semibold tracking-tight">XHub Traffic</h1>
        <p className="mt-3 text-muted">The site is being updated. Please come back later.</p>
        <p className="mt-8 text-sm text-muted">Copyright owner? <Link href="/dmca" className="text-accent hover:underline">Submit a DMCA notice</Link></p>
      </div>
    </main>
  );
}
