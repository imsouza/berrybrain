import { LegalPage } from "@/components/public-site/public-pages";
import { SupportContact } from "@/components/public-site/support-contact";

export default function Contact() {
  return (
    <LegalPage title="Contact">
      <p>For support, account help, privacy requests, or questions, <SupportContact />.</p>
      <p>For a security problem, do not post the details in public: open an issue that asks for a private channel, and the maintainer will reply there.</p>
      <p>Please do not send passwords, API keys, private notes, or recovery codes by email.</p>
      <p>For support, include the page, browser, approximate time, and what action failed. For security reports, include reproducible steps and impact without accessing data that is not yours.</p>
      <p>For account or privacy requests, use the email tied to the account whenever possible so ownership can be verified faster.</p>
    </LegalPage>
  );
}
