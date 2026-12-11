import LoginPage from "./home/login/page";

// El proxy de NextAuth gestiona la redirección por rol si existe sesión activa
export default function RootPage() {
  return <LoginPage />;
}
