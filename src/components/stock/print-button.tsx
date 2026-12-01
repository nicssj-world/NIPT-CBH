"use client";
/** Prints the current page (the stock summary is a print-styled HTML page; Stock-BM's PrintButton). */
export function PrintButton(){return <button type="button" className="button" onClick={()=>window.print()}>พิมพ์ / Print</button>;}
