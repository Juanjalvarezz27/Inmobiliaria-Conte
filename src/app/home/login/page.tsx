import { Metadata } from "next";
import Image from "next/image";
import { LoginForm } from "@/components/login/login-form";

export const metadata: Metadata = {
  title: "Iniciar Sesión | Inmobiliaria CONTÉ C.A",
  description: "Portal de acceso para administradores, empleados e inquilinos.",
};

export default function LoginPage() {
  return (
    <div className="flex-1 flex flex-col">
      {/* Cabecera pública ligera para no acoplar acciones de servidor del Navbar autenticado */}
      <header className="sticky top-0 z-50 bg-[#1C2539] text-white border-b border-white/10 shadow-lg">
        <div className="w-full px-4 sm:px-6 lg:px-10 xl:px-12">
          <div className="flex items-center justify-between h-20">
            <div className="flex items-center gap-3 select-none">
              <Image
                src="/Logo.png"
                alt="Inmobiliaria Conté C.A"
                width={46}
                height={46}
                priority
                className="h-11 w-auto object-contain rounded-lg bg-white p-0.5"
              />
              <span className="font-heading font-extrabold text-lg sm:text-xl tracking-tight text-white">
                Inmobiliaria CONTÉ
              </span>
            </div>
          </div>
        </div>
      </header>
      <main className="flex-1 relative flex items-center justify-center p-4 sm:p-6 lg:p-8 font-sans bg-slate-100 overflow-hidden">
        {/* Tarjeta de login en blanco puro con sombra pronunciada para despegarla del fondo */}
        <div className="w-full max-w-md relative z-10">
          <div className="bg-white rounded-2xl p-5 sm:p-8 lg:p-10 shadow-2xl shadow-slate-300/50 border border-slate-200/80">
            <LoginForm />
          </div>
        </div>
      </main>
    </div>
  );
}
