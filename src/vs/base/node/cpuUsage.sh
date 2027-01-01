#!/bin/bash

function get_total_cpu_time() {
  # Read the first line of /proc/stat and remove the cpu prefix
  CPU=(`sed -n 's/^cpu\s//p' /proc/stat`)

  # guest and guest_nice are already included in user and nice.
  for VALUE in "${CPU[@]:0:8}"; do
    let $1=$1+$VALUE
  done
}

function read_process_cpu_time() {
  local file="/proc/$1/stat"
  local stat
  # A process can exit during either read. Only ignore errors if it has gone away.
  if ! { stat=$(<"$file"); } 2>/dev/null || [[ -z $stat ]]; then
    if [[ -e $file ]]; then
      echo "Failed to read $file" >&2
      exit 1
    fi
    return 1
  fi

  # Skip the PID and parenthesized name (which can contain spaces and ')').
  # utime and stime are fields 14 and 15, counting from 1 in the full record.
  local -a fields
  read -r -a fields <<< "${stat##*) }"
  PROCESS_TIME=$((fields[11] + fields[12]))
}

# Count the CPUs in the aggregate, not just those in this process's affinity mask.
CPU_COUNT=$(grep -c '^cpu[0-9]' /proc/stat) || exit 1
TOTAL_TIME_BEFORE=0
get_total_cpu_time TOTAL_TIME_BEFORE

declare -a PROCESS_BEFORE_TIMES
ITER=0
for PID in "$@"; do
  if read_process_cpu_time "$PID"; then
    PROCESS_BEFORE_TIMES[$ITER]=$PROCESS_TIME
  fi
  ((++ITER))
done

# Wait for a second
sleep 1

TOTAL_TIME_AFTER=0
get_total_cpu_time TOTAL_TIME_AFTER

TOTAL_DELTA=$((TOTAL_TIME_AFTER - TOTAL_TIME_BEFORE))
ITER=0
for PID in "$@"; do
  if [[ -n ${PROCESS_BEFORE_TIMES[$ITER]} ]] && read_process_cpu_time "$PID"; then
    PROCESS_DELTA=$((PROCESS_TIME - PROCESS_BEFORE_TIMES[ITER]))
    # Like top, report 100% for one fully used logical CPU.
    CPU_USAGE=$((100 * PROCESS_DELTA * CPU_COUNT / TOTAL_DELTA))
  else
    CPU_USAGE=0
  fi

  # Parent script reads from stdout, so echo result to be read
  echo $CPU_USAGE
  ((++ITER))
done
