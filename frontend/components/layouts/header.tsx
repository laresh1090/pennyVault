"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

interface NavItem {
  name: string;
  href: string;
  children?: NavItem[];
}

const PRODUCT_PAGES = ["/installments", "/affiliates", "/harjota"];

const products: NavItem = {
  name: "Products",
  href: "/#products",
  children: [
    { name: "Installments", href: "/installments" },
    { name: "Affiliates", href: "/affiliates" },
    { name: "Harjota", href: "/harjota" },
  ],
};

const common: NavItem[] = [
  { name: "Pricing", href: "/pricing" },
  { name: "Docs", href: "/docs" },
  { name: "Contact", href: "/contact" },
];

/** Same menus as the residem pages: product pages swap "Platform" for their own sections. */
function menuFor(pathname: string): NavItem[] {
  if (PRODUCT_PAGES.includes(pathname)) {
    return [
      products,
      { name: "Features", href: `${pathname}#features` },
      { name: "How It Works", href: `${pathname}#how-it-works` },
      ...common,
    ];
  }
  return [products, { name: "Platform", href: "/#platform" }, ...common];
}

export default function Header() {
  const pathname = usePathname();
  const menu = menuFor(pathname);
  const [currentSection, setCurrentSection] = useState("");

  // Highlight in-page links (e.g. Platform, Features) while their section is on screen.
  useEffect(() => {
    const sections = document.querySelectorAll("section[id]");
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) setCurrentSection(entry.target.id);
        });
      },
      { threshold: 0.5 },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, [pathname]);

  const isActive = (item: NavItem): boolean => {
    if (item.children) return item.children.some((c) => c.href === pathname);
    const [path, hash] = item.href.split("#");
    if (hash) return path === pathname && currentSection === hash;
    return item.href === pathname;
  };

  return (
    <header className="header-light">
      <div className="container">
        <div className="row">
          <div className="col-md-12">
            <div className="de-flex">
              <div className="de-flex-col">
                <div id="logo">
                  <Link href="/" className="pv-logo dark">
                    Penny<span>Vault</span>
                  </Link>
                </div>
              </div>

              <div className="de-flex-col header-col-mid">
                <ul id="mainmenu">
                  {menu.map((item) => (
                    <li key={item.name}>
                      <Link className={`menu-item${isActive(item) ? " active" : ""}`} href={item.href}>
                        {item.name}
                      </Link>
                      {item.children && (
                        <ul>
                          {item.children.map((child) => (
                            <li key={child.href}>
                              <Link href={child.href} className={child.href === pathname ? "active" : undefined}>
                                {child.name}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="de-flex-col">
                <div className="menu_side_area">
                  <Link href="/login" className="pv-signin sm-hide">
                    Sign In
                  </Link>
                  <Link href="/onboarding" className="btn-main fx-slide sm-hide">
                    <span>Start Free Trial</span>
                  </Link>
                  <span id="menu-btn"></span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
