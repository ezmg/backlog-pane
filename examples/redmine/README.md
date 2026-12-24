# Un Redmine de ejemplo

Un Redmine 6.0 de verdad en tu equipo, con dos proyectos y siete peticiones inventadas, para
probar `backlog-sync` sin tocar el de tu trabajo. Necesita [Docker](https://docs.docker.com/get-docker/)
abierto. Solo se puede entrar desde tu propio equipo.

Desde esta carpeta, arráncalo (la primera vez descarga la imagen):

```bash
docker compose up -d --wait
```

Crea los datos. Al final muestra el usuario, la contraseña y la clave de API:

```bash
docker compose exec redmine bundle exec rails runner -e production /seed.rb
```

Redmine está en <http://localhost:8085>. Ahora, en otra carpeta, por ejemplo una de prueba vacía:

```bash
backlog-sync setup
```

Como dirección, pega `http://localhost:8085/projects/app-demo`.

Para pararlo sin perder los datos:

```bash
docker compose stop
```

Para borrarlo del todo, datos incluidos:

```bash
docker compose down -v
```
