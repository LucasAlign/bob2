import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { BobWorkspace } from "@/components/bob-workspace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bob | Collab" };

export default async function BobPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  return <>
    <link rel="stylesheet" href="/bob/workspace.css" />
    <BobWorkspace />
  </>;
}

