interface Account {
  id: string;
  email: string;
  verified: boolean;
}
const main = () => document.querySelector<HTMLElement>("#main")!;
async function api(path: string, body?: Record<string, string>) {
  const res = await fetch("/api/auth/" + path, {
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error || "Account service unavailable.");
  return value;
}
export async function requireAccount(): Promise<void> {
  if (location.protocol === "file:") return;
  const me: Account | null = await api("me");
  if (me) {
    document.querySelector("aside")!.removeAttribute("hidden");
    const bar = document.querySelector(".headerinfo")!;
    if (!document.querySelector("#logout")) {
      const label = document.createElement("span");
      label.textContent = me.email;
      label.className = "small";
      const logout = document.createElement("button");
      logout.id = "logout";
      logout.textContent = "Sign out";
      logout.onclick = async () => {
        logout.disabled = true;
        try {
          await api("logout", {});
          location.reload();
        } catch {
          logout.disabled = false;
          logout.textContent = "Retry sign out";
        }
      };
      bar.append(label, logout);
    }
    if (!(await api("profile")).complete) {
      main().innerHTML =
        '<section class="formcard"><h1>Professional profile</h1><form id="professional"><label>Full name as it should appear on certificates<input name="name" maxlength="160" autocomplete="name" required></label><label>NCHK registration or enrolment numbers, one per line<textarea name="numbers" required></textarea></label><p role="alert"></p><button class="primary">Save profile</button></form></section>';
      await new Promise<void>((resolve) => {
        const form = document.querySelector<HTMLFormElement>("#professional")!;
        form.onsubmit = async (e) => {
          e.preventDefault();
          const fields = new FormData(form);
          const button = form.querySelector("button")!;
          button.disabled = true;
          try {
            await api("profile", {
              name: String(fields.get("name")),
              numbers: String(fields.get("numbers")),
            });
            resolve();
          } catch (error) {
            form.querySelector("p")!.textContent =
              error instanceof Error
                ? error.message
                : "Unable to save profile.";
            button.disabled = false;
          }
        };
      });
    }
    return;
  }
  document.querySelector("aside")!.setAttribute("hidden", "");
  document.body.classList.add("learner");
  await new Promise<void>((resolve) => {
    let register = false;
    const show = () => {
      main().innerHTML = `<section class="formcard"><h1>${register ? "Create your account" : "Sign in"}</h1><p>${register ? "Register to manage your courses or take part in a course." : "Open your course workspace with your email and password."}</p><form id="accountForm"><label>Email address<input type="email" name="email" autocomplete="username" maxlength="254" required></label><label>Password<input type="password" name="password" autocomplete="${register ? "new-password" : "current-password"}" ${register ? 'minlength="12"' : ""} maxlength="256" required></label>${register ? '<p class="small muted">Use at least 12 characters. Use your registered course email address.</p><label>Confirm password<input type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="256" required></label>' : ""}<p id="authError" role="alert"></p><button class="primary">${register ? "Create account" : "Sign in"}</button></form><p><button id="switchAccount" class="linklike">${register ? "Already registered? Sign in" : "Create an account"}</button></p></section>`;
      document.querySelector<HTMLButtonElement>("#switchAccount")!.onclick =
        () => {
          register = !register;
          show();
        };
      document.querySelector<HTMLFormElement>("#accountForm")!.onsubmit =
        async (event) => {
          event.preventDefault();
          const form = event.currentTarget as HTMLFormElement;
          const fields = new FormData(form);
          const email = String(fields.get("email")),
            password = String(fields.get("password"));
          const error = document.querySelector<HTMLElement>("#authError")!;
          if (register && password !== fields.get("confirm")) {
            error.textContent = "Passwords must match.";
            return;
          }
          const button = form.querySelector("button")!;
          button.disabled = true;
          document.querySelector<HTMLButtonElement>(
            "#switchAccount",
          )!.disabled = true;
          try {
            await api(register ? "register" : "login", { email, password });
            document.body.classList.remove("learner");
            await requireAccount();
            resolve();
          } catch (e) {
            error.textContent =
              e instanceof Error ? e.message : "Account service unavailable.";
            button.disabled = false;
            document.querySelector<HTMLButtonElement>(
              "#switchAccount",
            )!.disabled = false;
          }
        };
    };
    show();
  });
}
