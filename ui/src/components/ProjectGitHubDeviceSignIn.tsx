import { lazy, Suspense, type ComponentProps } from "react";

const DeviceForm = lazy(() => import("./ProjectGitHubDeviceSignInForm").then(module => ({
  default: module.ProjectGitHubDeviceSignIn,
})));

export function ProjectGitHubDeviceSignIn(props: ComponentProps<typeof DeviceForm>) {
  return <Suspense fallback={<p role="status">Loading GitHub sign-in…</p>}>
    <DeviceForm key={props.companyId} {...props} />
  </Suspense>;
}
