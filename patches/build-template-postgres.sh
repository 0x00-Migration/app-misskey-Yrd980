#!/bin/bash
# Build a pre-migrated PostgreSQL template tarball for one app by running
# its adapter once against an empty data directory, then packaging the
# resulting data directory (+ Misskey migrations stamp).
# Usage: perf3-template-build.sh misskey|peertube
set -u
export HOME=/home/tester
# PostgreSQL refuses to run as root; the adapter spawns it directly.
if [ "$(id -un)" != tester ]; then
  exec su tester -c "bash $0 $1"
fi
APP=$1
REPO=/home/tester/$APP-repo
FAKE=/tmp/tpl-$APP
SVC=$FAKE/acde/storage/app-$APP/services
PGDATA=$SVC/postgres
if [ "$APP" = misskey ]; then DBUSER=misskey; DBNAME=misskey_dopame; LISTEN='Now listening on port 3000'; else DBUSER=peertube; DBNAME=peertube_dopame; LISTEN='HTTP server listening'; fi

echo "=== template build: $APP ==="
rm -rf $FAKE $PGDATA
mkdir -p $FAKE/acde/apps/$APP $FAKE/acde/storage/app-$APP $SVC/pgsocket
cd $REPO
export ACDE_APP_DATA=$FAKE/acde/apps/$APP
unset ACDE_APP_SOCKETS PORT BUN_PRELOAD
setsid bun src/server.ts > /tmp/tpl-$APP.log 2>&1 &
PID=$!
echo "adapter pid $PID"
for i in $(seq 1 90); do
  if grep -q "$LISTEN" /tmp/tpl-$APP.log 2>/dev/null; then echo "listening after ~$((i*2))s"; break; fi
  if ! kill -0 $PID 2>/dev/null; then echo "adapter exited early"; tail -30 /tmp/tpl-$APP.log; exit 1; fi
  sleep 2
done
grep -E 'migrations applied|Creating the administrator|Database .* is ready|initializing PostgreSQL' /tmp/tpl-$APP.log | head -5
sleep 3
echo '--- checkpoint ---'
LD_LIBRARY_PATH=$REPO/runtime/lib $REPO/runtime/bin/psql -h $SVC/pgsocket -p 5432 -U $DBUSER -d $DBNAME -c 'CHECKPOINT' 2>&1 | head -2
echo '--- stopping adapter process group ---'
kill -TERM -$PID 2>/dev/null
for i in $(seq 1 15); do kill -0 $PID 2>/dev/null || break; sleep 2; done
kill -9 -$PID 2>/dev/null
sleep 2
LD_LIBRARY_PATH=$REPO/runtime/lib $REPO/runtime/bin/pg_ctl -D $PGDATA status >/dev/null 2>&1 && LD_LIBRARY_PATH=$REPO/runtime/lib $REPO/runtime/bin/pg_ctl -D $PGDATA stop -m fast -w -t 20
rm -f $PGDATA/postmaster.pid $PGDATA/postmaster.opts
ls $PGDATA/PG_VERSION && du -sh $PGDATA
if [ "$APP" = misskey ]; then
  ls -l $SVC/migrations-stamp.json || { echo "stamp missing"; exit 1; }
  cat $SVC/migrations-stamp.json; echo
  tar -czf $REPO/runtime/template-postgres.tar.gz -C $SVC postgres migrations-stamp.json
else
  tar -czf $REPO/runtime/template-postgres.tar.gz -C $SVC postgres
fi
ls -lh $REPO/runtime/template-postgres.tar.gz

echo '--- smoke: extract + start PG from template ---'
V=/tmp/tplverify-$APP; rm -rf $V; mkdir -p $V/services $V/sock
tar -xzf $REPO/runtime/template-postgres.tar.gz -C $V/services
ls $V/services
export LD_LIBRARY_PATH=$REPO/runtime/lib
$REPO/runtime/bin/postgres -D $V/services/postgres -p 5432 -k $V/sock -c listen_addresses= -c shared_buffers=64MB -c shared_memory_type=mmap > /tmp/tplverify-$APP.log 2>&1 &
VPG=$!
for i in $(seq 1 30); do $REPO/runtime/bin/pg_isready -h $V/sock -p 5432 -U $DBUSER -d $DBNAME >/dev/null 2>&1 && break; sleep 1; done
if [ "$APP" = misskey ]; then
  $REPO/runtime/bin/psql -h $V/sock -p 5432 -U $DBUSER -d $DBNAME -tAc 'SELECT count(*) FROM migrations'
else
  $REPO/runtime/bin/psql -h $V/sock -p 5432 -U $DBUSER -d $DBNAME -tAc "SELECT count(*) FROM \"SequelizeMeta\""
fi
$REPO/runtime/bin/pg_ctl -D $V/services/postgres stop -m fast -w -t 20 >/dev/null 2>&1
kill $VPG 2>/dev/null
echo "=== template build done: $APP ==="
