import type { Metadata } from "next";
import { MarketingClerkBridge } from "@/components/marketing/MarketingClerkBridge";
import { SignOutNow } from "./SignOutNow";

export const metadata: Metadata = {
  title: "Signing out — BlackOut",
  robots: { index: false, follow: false },
};

/** Works from any page (marketing pages render without the auth provider): mounts it, signs out, goes home. */
export default function SignOutPage() {
  return (
    <MarketingClerkBridge>
      <SignOutNow />
    </MarketingClerkBridge>
  );
}
