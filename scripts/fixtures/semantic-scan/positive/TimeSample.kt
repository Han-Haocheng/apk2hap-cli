package demo

import java.text.SimpleDateFormat
import java.time.Instant
import java.time.LocalDate
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.TimeZone

fun calStart(): Calendar = Calendar.getInstance()

fun gregorian(): GregorianCalendar = GregorianCalendar(1582, 9, 15)

fun stamp(): Instant = Instant.now()

fun day(): LocalDate = LocalDate.now()

fun zone(): TimeZone = TimeZone.getDefault()

fun fmt(): SimpleDateFormat = SimpleDateFormat("yyyy-MM-dd")
