cd /tmp/sbtest
P="psql -h /tmp -p 54329 -U postgres -d t -q -X"
$P -f harness.sql >/dev/null
$P -v ON_ERROR_STOP=1 -f rls_tests.sql >/dev/null 2>/tmp/sbtest/err.txt || { head /tmp/sbtest/err.txt; }
$P -v ON_ERROR_STOP=1 -f mod_tests.sql >/dev/null 2>/tmp/sbtest/err2.txt || { head /tmp/sbtest/err2.txt; }
$P -v ON_ERROR_STOP=1 -f quota_tests.sql >/dev/null 2>/tmp/sbtest/err3.txt || { head /tmp/sbtest/err3.txt; }
$P -v ON_ERROR_STOP=1 -f notif_tests.sql >/dev/null 2>/tmp/sbtest/err4.txt || { head /tmp/sbtest/err4.txt; }
$P -At -F ' | ' -c "select case when got=want then 'PASS' else 'FAIL' end, name, got, want from test.res order by n" | awk -F' [|] ' '{print} /^FAIL/{f++} /^PASS/{p++} END{print "pass="p" fail="f+0}'
