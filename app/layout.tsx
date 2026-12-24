import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "北美知識大亨", description: "跟著湯姆與哈克探索北美・個人閱讀與課堂場次" };
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="zh-Hant"><body>{children}</body></html>;}
