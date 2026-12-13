import Header from "./header";
import Footer from "./footer";
import ChatWidget from "../chat/chat-widget";
import TemplateScripts from "./template-scripts";

/** The public-site frame from the residem pages: wrapper, header, page, footer, chat. */
export default function SiteShell({ children, chat = true }: { children: React.ReactNode; chat?: boolean }) {
  return (
    <>
      <div id="wrapper">
        <div className="float-text show-on-scroll">
          <span>
            <a href="#">Scroll to top</a>
          </span>
        </div>
        <div className="scrollbar-v show-on-scroll"></div>

        <Header />
        {children}
      </div>

      <Footer />
      {chat && <ChatWidget />}

      {/* jQuery template behaviour (vendors.js -> designesia.js); loads after hydration */}
      <TemplateScripts />
    </>
  );
}
