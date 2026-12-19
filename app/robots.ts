import type { MetadataRoute } from "next";
import { MARCA } from "@/lib/marca";
import { urlCanonica } from "@/lib/url";

// The storefront is meant to be found. Everything else is not: /(app) needs a
// session, and /cotizacion/<token> is shared with the one customer whose quote
// it is — a quote has no business turning up in a search result.
//
// The query strings are blocked deliberately, and it is the whole point of
// this file. /tienda takes marca, cat, cal and page, which multiply into a URL
// space with no natural end: every combination is a distinct page, each one a
// database read, and a crawler will happily walk all of them. That is the
// shape of the traffic that emptied the egress quota. Products are reachable
// through the sitemap by their own path instead, so blocking the filters costs
// no coverage.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        // The longest rule that matches wins, not the first one.
        allow: [
          // Ruli's home is the shop's front door; Fiable's is the staff's.
          ...(MARCA.id === "ruli" ? ["/$"] : []),
          "/tienda",
          "/tienda/",
          // What those pages load. Without the icon Google shows a globe, and
          // without the styles it judges an unstyled page.
          "/_next/static/",
          "/landing/",
          "/icono-",
        ],
        // Any query string, in any order. The two /tienda ones are needed
        // because "/tienda" is longer than "/*?" and would let filters through.
        disallow: ["/", "/*?", "/tienda?", "/tienda/*?"],
      },
    ],
    sitemap: `${urlCanonica()}/sitemap.xml`,
  };
}
