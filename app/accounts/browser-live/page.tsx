import { SecureBrowserLiveView } from "@/components/operations/accounts/secure-browser-live-view";

export const metadata = { title: "Browser Live View · AgentOS" };

export const dynamic = "force-dynamic";

export default function BrowserLivePage() {
  return <SecureBrowserLiveView />;
}
