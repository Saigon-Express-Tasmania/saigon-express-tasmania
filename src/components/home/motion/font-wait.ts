/** A slow connection must not keep the text waiting longer than this. */
const LONGEST_WAIT_MS = 1000;

/**
 * Runs inline, before the first paint. The text that opens the page waits for
 * its fonts (`data-fonts="loading"` on the root element, see hero.css and
 * ticker.css). Otherwise the headline rises in a stand-in font, which breaks
 * its lines elsewhere, and then jumps.
 *
 * The fonts have to be asked for by name: `document.fonts.ready` is already
 * true at this point, because nothing has used them yet.
 */
export const FONT_WAIT_SCRIPT = `(function(root){
var fonts=document.fonts;
if(!fonts||!fonts.load)return;
var style=getComputedStyle(root),
serif=style.getPropertyValue("--font-serif"),
sans=style.getPropertyValue("--font-dm-sans"),
text=document.documentElement.lang==="vi"?"aạđ":"a",
show=function(){delete root.dataset.fonts};
root.dataset.fonts="loading";
Promise.all(["500 1em "+serif,"italic 500 1em "+serif,"700 1em "+sans].map(function(font){
return fonts.load(font,text)
})).then(show,show);
setTimeout(show,${LONGEST_WAIT_MS})
})(document.currentScript.parentElement);`;
