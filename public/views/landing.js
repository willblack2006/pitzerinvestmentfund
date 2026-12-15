// What a signed-out visitor sees on every page: the fund's data is for members only.
import { sessionInfo } from "../shared.js";

export function mountLanding(container) {
  const setup = sessionInfo().setupNeeded;
  container.innerHTML = `
    <div class="landing">
      <div class="page-head"><h2 tabindex="-1">Members only</h2></div>
      <p>The Pitzer Investment Fund is a student-run portfolio. Its holdings, research and performance are visible to members once they sign in.</p>
      <button type="button" class="btn btn-primary" data-signin>${setup ? "Create the admin account" : "Sign in"}</button>
      <p class="muted small">Got an invite or join link? Open it and you can set up your account. No invite yet? Ask one of the fund's officers or its faculty advisor for one.</p>
    </div>`;
}
