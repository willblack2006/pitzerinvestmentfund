// "Why is it cheap?" investigation page (screener plan). Server: routes/whyCheap.js.
export default { pattern: "why-cheap/:symbol", load: () => import("../views/whyCheap.js"), section: "research" };
