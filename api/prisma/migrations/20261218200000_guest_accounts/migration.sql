-- v1.1 · Modo invitado. Aditiva: una columna con valor por omisión (todas las cuentas de antes quedan como no-invitado)
-- y un índice para contar los invitados vivos (tope de 30) sin recorrer toda la tabla.

-- AlterTable
ALTER TABLE "users" ADD COLUMN "is_guest" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "users_is_guest_expires_at_idx" ON "users"("is_guest", "expires_at");

-- SQL a mano: lo que hace a un invitado «invitado», amarrado en la base y no solo en el código. Un error en la API
-- (o un admin) no puede dejar a un invitado con contraseña, con un rol de más nivel, con un correo que se pueda
-- entregar o sin fecha de borrado. El rol 1 es «usuario» (nivel 0), fila fija desde la primera migración.
-- `expires_at IS NOT NULL` va explícito: un CHECK con un NULL no valida nada (lección 13).
ALTER TABLE "users" ADD CONSTRAINT "users_guest_shape" CHECK (
  NOT "is_guest" OR (
    "password_hash" IS NULL
    AND "role_id" = 1
    AND "expires_at" IS NOT NULL
    AND "email" ~ '^invitado-[0-9a-f]{32}@invitado\.invalid$'
  )
);

-- Y al revés: nadie que no sea invitado puede usar el dominio reservado de los invitados (un registro con ese correo
-- se haría pasar por invitado en la pantalla del admin).
ALTER TABLE "users" ADD CONSTRAINT "users_guest_domain_reserved" CHECK ("is_guest" OR "email" !~ '@invitado\.invalid$');
